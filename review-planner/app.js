const STORAGE_KEY = "reviewPlanner.v1";
const todayIso = () => toIso(new Date());
const toIso = (date) => {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return `${copy.getFullYear()}-${String(copy.getMonth() + 1).padStart(2, "0")}-${String(copy.getDate()).padStart(2, "0")}`;
};
const addDays = (iso, days) => {
  const date = new Date(`${iso}T00:00:00`);
  date.setDate(date.getDate() + days);
  return toIso(date);
};
const daysBetween = (fromIso, toIsoValue) => {
  const from = new Date(`${fromIso}T00:00:00`);
  const to = new Date(`${toIsoValue}T00:00:00`);
  return Math.floor((to - from) / 86400000);
};
const uid = () => globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;

const labels = {
  relearn: "재학습 필요",
  unstable: "불안정함",
  understood: "대체로 이해",
  mastered: "확실히 숙지",
};

const initialPlan = [
  { offset: 0, stage: "당일 밤" },
  { offset: 1, stage: "1일 후" },
  { offset: 3, stage: "3일 후" },
  { offset: 7, stage: "7일 후" },
];

const followUpPlan = {
  mastered: [{ offset: 30, stage: "30일 후" }],
  understood: [{ offset: 14, stage: "14일 후" }],
  unstable: [{ offset: 3, stage: "3일 후" }, { offset: 7, stage: "7일 후" }],
  relearn: [{ offset: 1, stage: "1일 후" }, { offset: 3, stage: "3일 후" }, { offset: 7, stage: "7일 후" }],
};

let state = loadState();
let viewDate = new Date();
let selectedDate = todayIso();
let pendingImages = [];
let activeReviewGroup = null;
let deferredInstallPrompt = null;

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

function loadState() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) return JSON.parse(saved);
  return {
    concepts: [],
    reviews: [],
    lastDelayCheck: null,
  };
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  $("#storageStatus").textContent = `로컬 저장 완료 ${new Date().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}`;
}

function applyDelayPolicy() {
  const today = todayIso();
  if (state.lastDelayCheck === today) return;
  const overdue = state.reviews
    .filter((review) => review.status !== "done" && review.dueDate < today)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  overdue.forEach((review) => {
    const delay = daysBetween(review.dueDate, today);
    if (delay <= 0) return;
    review.dueDate = today;
    review.delayedDays = (review.delayedDays || 0) + delay;
    review.priority = review.delayedDays >= 2 ? 100 + review.delayedDays : 50 + review.delayedDays;

    state.reviews.forEach((future) => {
      if (
        future.id !== review.id &&
        future.conceptId === review.conceptId &&
        future.status !== "done" &&
        future.dueDate > today
      ) {
        future.dueDate = addDays(future.dueDate, delay);
      }
    });
  });

  state.lastDelayCheck = today;
  if (overdue.length) saveState();
}

function createReviewsForConcept(concept, baseDate, plan, cycle) {
  plan.forEach((item) => {
    state.reviews.push({
      id: uid(),
      conceptId: concept.id,
      dueDate: addDays(baseDate, item.offset),
      stage: item.stage,
      cycle,
      status: "pending",
      delayedDays: 0,
      priority: 0,
      createdAt: new Date().toISOString(),
    });
  });
}

function matchingReviews() {
  const unit = $("#unitFilter").value;
  const status = $("#statusFilter").value;
  const from = $("#fromFilter").value;
  const to = $("#toFilter").value;

  return state.reviews.filter((review) => {
    const concept = getConcept(review.conceptId);
    if (!concept) return false;
    if (unit !== "all" && concept.unit !== unit) return false;
    if (status !== "all" && review.status !== status) return false;
    if (from && review.dueDate < from) return false;
    if (to && review.dueDate > to) return false;
    return true;
  });
}

function getConcept(id) {
  return state.concepts.find((concept) => concept.id === id);
}

function groupByTopic(reviews) {
  const groups = new Map();
  reviews.forEach((review) => {
    const concept = getConcept(review.conceptId);
    if (!concept) return;
    const key = `${review.dueDate}|${concept.subject}|${concept.unit}|${concept.topic}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        date: review.dueDate,
        subject: concept.subject,
        unit: concept.unit,
        topic: concept.topic,
        reviews: [],
        concepts: [],
      });
    }
    const group = groups.get(key);
    group.reviews.push(review);
    if (!group.concepts.some((item) => item.id === concept.id)) group.concepts.push(concept);
  });
  return Array.from(groups.values()).sort((a, b) => {
    const ap = Math.max(...a.reviews.map((review) => review.priority || 0));
    const bp = Math.max(...b.reviews.map((review) => review.priority || 0));
    return bp - ap || a.unit.localeCompare(b.unit, "ko") || a.topic.localeCompare(b.topic, "ko");
  });
}

function renderFilters() {
  const units = Array.from(new Set(state.concepts.map((concept) => concept.unit))).sort((a, b) => a.localeCompare(b, "ko"));
  $("#unitFilter").innerHTML = `<option value="all">전체 단원</option>${units.map((unit) => `<option value="${escapeHtml(unit)}">${escapeHtml(unit)}</option>`).join("")}`;
}

function renderCalendar() {
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  $("#monthLabel").textContent = `${year}년 ${month + 1}월`;
  const first = new Date(year, month, 1);
  const start = new Date(first);
  start.setDate(first.getDate() - first.getDay());
  const reviews = matchingReviews();
  const grid = $("#calendarGrid");
  grid.innerHTML = "";

  for (let i = 0; i < 42; i += 1) {
    const date = new Date(start);
    date.setDate(start.getDate() + i);
    const iso = toIso(date);
    const dayReviews = reviews.filter((review) => review.dueDate === iso);
    const groups = groupByTopic(dayReviews);
    const cell = document.createElement("button");
    cell.className = "day-cell";
    if (date.getMonth() !== month) cell.classList.add("other");
    if (iso === selectedDate) cell.classList.add("selected");
    if (iso === todayIso()) cell.classList.add("today");
    cell.innerHTML = `<span class="date-number">${date.getDate()}</span>`;
    groups.slice(0, 3).forEach((group) => {
      const chip = document.createElement("span");
      const warning = group.reviews.some((review) => (review.delayedDays || 0) >= 2);
      chip.className = `unit-chip${warning ? " warning" : ""}`;
      chip.textContent = group.unit;
      cell.appendChild(chip);
    });
    if (groups.length > 3) {
      const chip = document.createElement("span");
      chip.className = "unit-chip";
      chip.textContent = `+${groups.length - 3}`;
      cell.appendChild(chip);
    }
    cell.addEventListener("click", () => {
      selectedDate = iso;
      renderAll();
    });
    grid.appendChild(cell);
  }
}

function renderTodos() {
  $("#selectedDateLabel").textContent = formatDate(selectedDate);
  const dayReviews = matchingReviews().filter((review) => review.dueDate === selectedDate);
  const groups = groupByTopic(dayReviews);
  const list = $("#todoList");
  if (!groups.length) {
    list.innerHTML = `<p class="empty">이 날짜에는 표시할 복습이 없습니다.</p>`;
    return;
  }

  list.innerHTML = "";
  groups.forEach((group) => {
    const card = document.createElement("article");
    const maxDelay = Math.max(...group.reviews.map((review) => review.delayedDays || 0));
    card.className = `todo-card${maxDelay >= 2 ? " warning" : ""}`;
    const pendingCount = group.reviews.filter((review) => review.status !== "done").length;
    const statusLabel = pendingCount ? `미완료 ${pendingCount}` : "완료";
    card.innerHTML = `
      <h3>${escapeHtml(group.unit)} · ${escapeHtml(group.topic)}</h3>
      <div class="todo-meta">
        <span class="badge">${escapeHtml(group.subject)}</span>
        <span class="badge">${statusLabel}</span>
        ${maxDelay >= 2 ? `<span class="badge warning">${maxDelay}일째 복습 지연</span>` : ""}
        ${renderCycleBadges(group.reviews)}
      </div>
      <div class="keyword-row"></div>
    `;
    const row = card.querySelector(".keyword-row");
    group.concepts.forEach((concept) => {
      const button = document.createElement("button");
      button.className = "keyword-button";
      button.textContent = concept.keyword;
      button.addEventListener("click", () => openReviewDialog(group, concept.id));
      row.appendChild(button);
    });
    list.appendChild(card);
  });
}

function renderCycleBadges(reviews) {
  const cycles = Array.from(new Set(reviews.map((review) => review.cycle))).filter((cycle) => cycle > 1);
  return cycles.map((cycle) => `<span class="badge cycle">${cycle}회독째</span>`).join("");
}

function renderLibrary(activeId) {
  const list = $("#conceptList");
  if (!state.concepts.length) {
    list.innerHTML = `<p class="empty">저장된 정리 페이지가 없습니다.</p>`;
    $("#noteView").innerHTML = `<p class="empty">새 개념을 먼저 저장해보세요.</p>`;
    return;
  }

  list.innerHTML = "";
  state.concepts.forEach((concept) => {
    const button = document.createElement("button");
    button.className = `concept-item${concept.id === activeId ? " active" : ""}`;
    button.innerHTML = `<strong>${escapeHtml(concept.keyword)}</strong><br><span>${escapeHtml(concept.unit)} · ${escapeHtml(concept.topic)}</span>`;
    button.addEventListener("click", () => renderLibrary(concept.id));
    list.appendChild(button);
  });

  const selected = getConcept(activeId) || state.concepts[0];
  renderNote(selected);
}

function renderNote(concept) {
  $("#noteView").innerHTML = `
    <p class="eyebrow">${escapeHtml(concept.subject)} / ${escapeHtml(concept.unit)} / ${escapeHtml(concept.topic)}</p>
    <h2>${escapeHtml(concept.keyword)}</h2>
    <section class="note-section">
      <h3>세부 키워드</h3>
      <p>${concept.detailKeywords.map(escapeHtml).join(", ") || "없음"}</p>
    </section>
    ${noteSection("개념 설명", concept.explanation)}
    ${noteSection("예시 / 적용 상황", concept.example)}
    ${noteSection("헷갈리는 지점", concept.confusing)}
    ${noteSection("나만의 한 줄 요약", concept.summary)}
    ${noteSection("복습용 질문", concept.questions)}
    <section class="note-section note-images">
      <h3>첨부 사진</h3>
      ${concept.images.length ? concept.images.map((src) => `<img src="${src}" alt="첨부 사진">`).join("") : "<p>없음</p>"}
    </section>
  `;
}

function noteSection(title, text) {
  return `<section class="note-section"><h3>${title}</h3><p>${escapeHtml(text || "없음")}</p></section>`;
}

function openReviewDialog(group, conceptId) {
  activeReviewGroup = group;
  const concept = getConcept(conceptId) || group.concepts[0];
  $("#dialogPath").textContent = `${concept.subject} / ${concept.unit} / ${concept.topic}`;
  $("#dialogTitle").textContent = concept.keyword;
  $("#reviewMemo").value = "";
  $("#reviewIssues").value = "";
  $("#ratingSelect").value = "understood";
  $("#hintBox").classList.add("hidden");
  renderHintBox(concept);
  $("#reviewDialog").showModal();
}

function renderHintBox(concept) {
  const pastMemos = state.reviews
    .filter((review) => review.conceptId === concept.id && review.reviewMemo)
    .map((review) => review.reviewMemo);
  $("#hintBox").innerHTML = `
    <div>${concept.detailKeywords.map((keyword) => `<span class="hint-keyword">${escapeHtml(keyword)}</span>`).join("") || "세부 키워드 없음"}</div>
    ${pastMemos.length ? `<div class="hint-memo">${pastMemos.map(escapeHtml).join("\n")}</div>` : ""}
  `;
}

function completeActiveTopic() {
  if (!activeReviewGroup) return;
  const rating = $("#ratingSelect").value;
  const memo = $("#reviewMemo").value.trim();
  const issues = $("#reviewIssues").value.trim();
  const completedAt = new Date().toISOString();
  activeReviewGroup.reviews.forEach((review) => {
    review.status = "done";
    review.completedAt = completedAt;
    review.rating = rating;
    review.reviewMemo = memo;
    review.issues = issues;
  });

  const cycle = Math.max(...activeReviewGroup.reviews.map((review) => review.cycle || 1));
  const shouldCreateFollowUp = activeReviewGroup.reviews.some((review) => review.stage === "7일 후" || cycle > 1);
  if (shouldCreateFollowUp) {
    activeReviewGroup.concepts.forEach((concept) => {
      createReviewsForConcept(concept, selectedDate, followUpPlan[rating], cycle + 1);
    });
  }

  saveState();
  $("#reviewDialog").close();
  renderAll();
}

function renderAll() {
  renderFiltersKeepValue();
  renderCalendar();
  renderTodos();
  renderLibrary();
}

function renderFiltersKeepValue() {
  const current = $("#unitFilter").value || "all";
  renderFilters();
  $("#unitFilter").value = Array.from($("#unitFilter").options).some((option) => option.value === current) ? current : "all";
}

function formatDate(iso) {
  return new Date(`${iso}T00:00:00`).toLocaleDateString("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function setupEvents() {
  setupPwa();
  $("#prevMonth").addEventListener("click", () => {
    viewDate.setMonth(viewDate.getMonth() - 1);
    renderCalendar();
  });
  $("#nextMonth").addEventListener("click", () => {
    viewDate.setMonth(viewDate.getMonth() + 1);
    renderCalendar();
  });
  $("#todayButton").addEventListener("click", () => {
    selectedDate = todayIso();
    viewDate = new Date();
    renderAll();
  });
  ["unitFilter", "statusFilter", "fromFilter", "toFilter"].forEach((id) => {
    $(`#${id}`).addEventListener("change", () => {
      renderCalendar();
      renderTodos();
    });
  });
  $$(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      $$(".tab").forEach((item) => item.classList.remove("active"));
      $$(".tab-pane").forEach((pane) => pane.classList.remove("active"));
      tab.classList.add("active");
      $(`[data-pane="${tab.dataset.tab}"]`).classList.add("active");
    });
  });
  $("#imageInput").addEventListener("change", handleImages);
  $("#conceptForm").addEventListener("submit", handleConceptSubmit);
  $("#showHints").addEventListener("click", () => $("#hintBox").classList.toggle("hidden"));
  $("#openNote").addEventListener("click", () => {
    const firstConcept = activeReviewGroup?.concepts[0];
    if (!firstConcept) return;
    $("#reviewDialog").close();
    $(`[data-tab="library"]`).click();
    renderLibrary(firstConcept.id);
    document.querySelector(".editor-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#completeTopic").addEventListener("click", completeActiveTopic);
}

function setupPwa() {
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("./service-worker.js").catch(() => {
      $("#storageStatus").textContent = "오프라인 캐시 준비 실패";
    });
  }

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    $("#installButton").hidden = false;
  });

  $("#installButton").addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    $("#installButton").hidden = true;
  });
}

function handleConceptSubmit(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const concept = {
    id: uid(),
    subject: form.get("subject").trim(),
    unit: form.get("unit").trim(),
    topic: form.get("topic").trim(),
    keyword: form.get("keyword").trim(),
    detailKeywords: form.get("detailKeywords").split(",").map((item) => item.trim()).filter(Boolean),
    explanation: form.get("explanation").trim(),
    example: form.get("example").trim(),
    confusing: form.get("confusing").trim(),
    summary: form.get("summary").trim(),
    questions: form.get("questions").trim(),
    images: pendingImages,
    createdAt: new Date().toISOString(),
  };

  state.concepts.push(concept);
  createReviewsForConcept(concept, todayIso(), initialPlan, 1);
  pendingImages = [];
  $("#imagePreview").innerHTML = "";
  event.currentTarget.reset();
  saveState();
  renderAll();
}

function handleImages(event) {
  pendingImages = [];
  $("#imagePreview").innerHTML = "";
  const files = Array.from(event.target.files || []);
  files.forEach((file) => {
    const reader = new FileReader();
    reader.onload = () => {
      pendingImages.push(reader.result);
      const img = document.createElement("img");
      img.src = reader.result;
      img.alt = file.name;
      $("#imagePreview").appendChild(img);
    };
    reader.readAsDataURL(file);
  });
}

applyDelayPolicy();
setupEvents();
renderAll();
