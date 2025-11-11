document.addEventListener("DOMContentLoaded", function () {
  const mobile = document.querySelector(".sidenav#mobile-menu");
  if (mobile) M.Sidenav.init(mobile, { edge: "left" });
  const formSide = document.querySelector(".side-form");
  M.Sidenav.init(formSide, { edge: "left" });

  M.FormSelect.init(document.querySelectorAll("select"));
  M.Tooltip.init(document.querySelectorAll(".tooltipped"));
  initializeFilters();

  document
    .getElementById("fab-add")
    .addEventListener("click", () => enterAddMode(true));

  document
    .querySelector(".add-transaction")
    .addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = collectTxFromForm();
      if (!payload) return;

      const isEdit = Boolean(payload.id);
      try {
        if (!store) {
          throw new Error("Data store unavailable.");
        }
        if (isEdit) {
          const original = currentTransactions.find((t) => t.id === payload.id);
          if (!original) {
            throw new Error("Transaction not found for editing.");
          }
          await store.update({ ...original, ...payload });
        } else {
          await store.create(payload);
        }
        enterAddMode(true);
        M.Sidenav.getInstance(formSide).close();
      } catch (error) {
        console.error("[UI] Failed to save transaction", error);
        M.toast({
          html: "Unable to save transaction. Please try again.",
          classes: "red darken-2",
        });
      }
    });

  document.getElementById("cancel-edit").addEventListener("click", () => {
    enterAddMode(true);
    M.Sidenav.getInstance(formSide).close();
  });

  renderAll();

  setupDataLayer();
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/serviceWorker.js").catch((error) => {
    console.warn("[ServiceWorker] Registration failed", error);
  });
}

let currentTransactions = [];
let store = null;

async function setupDataLayer() {
  store = window.dataStore;
  if (!store) {
    console.error(
      "[UI] Data store is not available. Check script loading order."
    );
    return;
  }

  try {
    currentTransactions = await store.init();
    renderAll();
    store.subscribe(handleDataUpdate);
    if (!navigator.onLine) {
      M.toast({
        html: "You're offline. Changes will sync when you're back online.",
        classes: "blue darken-2",
      });
    }
  } catch (error) {
    console.error("[UI] Failed to initialize data layer", error);
    M.toast({
      html: "Unable to load data. Using offline cache.",
      classes: "orange darken-2",
    });
    currentTransactions = [];
    renderAll();
  }
}

function handleDataUpdate({ data, reason, meta }) {
  currentTransactions = Array.isArray(data) ? data.slice() : [];
  renderAll();

  if (meta && meta.toast && meta.toast.message) {
    M.toast({
      html: meta.toast.message,
      classes: meta.toast.classes || "grey darken-3 white-text",
    });
  } else if (
    reason === "initial-offline" ||
    reason === "offline" ||
    reason === "sync-failed"
  ) {
    M.toast({
      html: "Working offline. We'll sync changes when we can.",
      classes: "blue darken-2",
    });
  }
}

function enterAddMode(reset = false) {
  document.getElementById("form-title").textContent = "Add Transaction";
  document.getElementById("submit-label").textContent = "Save";
  document.getElementById("cancel-edit").style.display = "none";
  document.getElementById("tx-id").value = "";
  if (reset) {
    document.querySelector(".add-transaction").reset();
    setSelectValue("tx-type", "expense");
    setSelectValue("tx-category", "Other");
    document.getElementById("tx-date").value = today(0);
    M.updateTextFields();
  }
}

function enterEditMode(tx) {
  document.getElementById("form-title").textContent = "Edit Transaction";
  document.getElementById("submit-label").textContent = "Update";
  document.getElementById("cancel-edit").style.display = "inline-block";
  document.getElementById("tx-id").value = tx.id;
  document.getElementById("tx-date").value = tx.date;
  document.getElementById("tx-desc").value = tx.desc;
  document.getElementById("tx-amount").value = tx.amount;
  setSelectValue("tx-type", tx.type);
  setSelectValue("tx-category", tx.category);
  M.updateTextFields();
}

window.__editTx = function (id) {
  const tx = currentTransactions.find((t) => t.id === id);
  if (!tx) {
    M.toast({
      html: "Transaction not found. It may have been removed.",
      classes: "orange darken-2",
    });
    return;
  }
  enterEditMode(tx);
  const formSide = document.querySelector(".side-form");
  M.Sidenav.getInstance(formSide).open();
};

function setSelectValue(id, val) {
  const el = document.getElementById(id);
  el.value = val;
  const inst = M.FormSelect.getInstance(el);
  if (inst) inst.destroy();
  M.FormSelect.init(el);
}

function today(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
}

function collectTxFromForm() {
  const idValue = document.getElementById("tx-id").value;
  const id = idValue ? idValue : undefined;
  const date = document.getElementById("tx-date").value || today(0);
  const desc = document.getElementById("tx-desc").value.trim();
  const amount = parseFloat(document.getElementById("tx-amount").value);
  const type = document.getElementById("tx-type").value;
  const category = document.getElementById("tx-category").value;
  if (!desc || isNaN(amount)) {
    M.toast({
      html: "Please enter description and amount",
      classes: "red darken-2",
    });
    return null;
  }
  return {
    id,
    date,
    desc,
    amount: Number(amount),
    type,
    category,
  };
}

function renderAll() {
  const list = document.getElementById("tx-list");
  const empty = document.getElementById("empty");
  const filteredData = getFilteredData(currentTransactions)
    .slice()
    .sort((a, b) => (a.date < b.date ? 1 : -1));

  list.innerHTML = "";
  if (filteredData.length === 0) {
    empty.style.display = "block";
    const emptyMessage = document.querySelector("#empty p");
    if (
      currentFilters.search ||
      currentFilters.type ||
      currentFilters.category
    ) {
      emptyMessage.textContent =
        "No transactions match your current filters. Try adjusting your search criteria.";
    } else if (navigator.onLine) {
      emptyMessage.textContent =
        "No transactions yet. Click the + button to add one.";
    } else {
      emptyMessage.textContent =
        "No transactions found offline. Add one and we'll sync it later.";
    }
  } else {
    empty.style.display = "none";
    filteredData.forEach((tx) => list.appendChild(renderCard(tx)));
  }

  const income = currentTransactions
    .filter((t) => t.type === "income")
    .reduce((sum, t) => sum + Number(t.amount || 0), 0);
  const expense = currentTransactions
    .filter((t) => t.type === "expense")
    .reduce((sum, t) => sum + Number(t.amount || 0), 0);

  document.getElementById("sum-income").textContent = money(income);
  document.getElementById("sum-expense").textContent = money(expense);
  document.getElementById("sum-balance").textContent = money(income - expense);
}

function money(n) {
  return `$${Number(n).toFixed(2)}`;
}

function iconFor(category) {
  switch (category) {
    case "Food":
      return "restaurant";
    case "Transport":
      return "directions_bus";
    case "Bills":
      return "receipt_long";
    case "Shopping":
      return "shopping_bag";
    case "Salary":
      return "attach_money";
    default:
      return "category";
  }
}

function renderCard(tx) {
  const row = document.createElement("div");
  row.className = "card-panel white row valign-wrapper";

  row.innerHTML = `
    <div class="col s2 m1">
      <div class="tx-icon"><i class="material-icons">${iconFor(
        tx.category
      )}</i></div>
    </div>
    <div class="col s7 m9">
      <h6 class="black-text" style="margin:0;">
        ${escapeHtml(tx.desc)}
        <small class="amount"> ${tx.type === "income" ? "+" : "-"} ${money(
    tx.amount
  )}</small>
      </h6>
      <p class="tx-meta">${escapeHtml(tx.category)} • ${escapeHtml(tx.date)}</p>
    </div>
    <div class="actions col s3 m2 right-align">
      <button class="btn-flat" data-action="edit" title="Edit"><i class="material-icons">edit</i></button>
      <button class="btn-flat" data-action="delete" title="Delete"><i class="material-icons">delete_outline</i></button>
    </div>
  `;

  row
    .querySelector("[data-action='edit']")
    .addEventListener("click", () => window.__editTx(tx.id));
  row
    .querySelector("[data-action='delete']")
    .addEventListener("click", () => handleDelete(tx.id));

  return row;
}

async function handleDelete(id) {
  try {
    if (!store) {
      throw new Error("Data store unavailable.");
    }
    await store.remove(id);
  } catch (error) {
    console.error("[UI] Failed to delete transaction", error);
    M.toast({
      html: "Unable to delete right now. Please try again.",
      classes: "red darken-2",
    });
  }
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

let currentFilters = {
  search: "",
  type: "",
  category: "",
};

function initializeFilters() {
  const searchInput = document.getElementById("search-input");
  const filterType = document.getElementById("filter-type");
  const filterCategory = document.getElementById("filter-category");

  searchInput.addEventListener("input", (e) => {
    currentFilters.search = e.target.value.toLowerCase().trim();
    renderAll();
  });

  filterType.addEventListener("change", (e) => {
    currentFilters.type = e.target.value;
    renderAll();
  });

  filterCategory.addEventListener("change", (e) => {
    currentFilters.category = e.target.value;
    renderAll();
  });

  document.getElementById("clear-filters").addEventListener("click", () => {
    currentFilters = { search: "", type: "", category: "" };
    document.getElementById("search-input").value = "";
    document.getElementById("filter-type").value = "";
    document.getElementById("filter-category").value = "";

    M.FormSelect.init(document.querySelectorAll("select"));
    M.updateTextFields();

    renderAll();
  });
}

function filterTransactions(data) {
  return data.filter((tx) => {
    if (currentFilters.search) {
      const searchTerm = currentFilters.search;
      const matchesSearch =
        tx.desc.toLowerCase().includes(searchTerm) ||
        tx.category.toLowerCase().includes(searchTerm) ||
        tx.amount.toString().includes(searchTerm) ||
        tx.date.includes(searchTerm);

      if (!matchesSearch) return false;
    }

    if (currentFilters.type && tx.type !== currentFilters.type) {
      return false;
    }

    if (currentFilters.category && tx.category !== currentFilters.category) {
      return false;
    }

    return true;
  });
}

function getFilteredData(data) {
  return filterTransactions(data);
}
