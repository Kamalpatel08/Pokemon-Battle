// Pokemon Battle Arena - main client script
// Handles logging in, account creation, the main menu, the store,
// the inventory, account details and the leaderboard.
// The battle screen lives in battle.js.

// --- Shared state

let currentAccount = null; // the logged in player's account (safe fields only)
let pokemonById = {}; // id -> Pokemon data, filled from /api/pokemon
let itemsList = []; // battle items, filled from /api/items

// The session token is kept in sessionStorage, which lasts for one browser tab.
// Passwords are never stored anywhere in the browser.
const TOKEN_KEY = "pokemonToken";
let sessionToken = sessionStorage.getItem(TOKEN_KEY) || "";

// --- Small helpers

// Every call to our own server goes through here so the session token and
// error handling only have to be written once.
async function api(path, options) {
  options = options || {};
  const headers = { "Content-Type": "application/json" };
  if (sessionToken) headers["x-session-token"] = sessionToken;
  const request = { method: options.method || "GET", headers: headers };
  if (options.body) request.body = JSON.stringify(options.body);
  let response;
  try {
    response = await fetch(path, request);
  } catch (networkError) {
    const error = new Error("Could not reach the server. Check your connection.");
    error.network = true;
    throw error;
  }
  let data = null;
  try {
    data = await response.json();
  } catch (jsonError) {
    data = null;
  }
  if (!response.ok) {
    let message = "Something went wrong. Please try again.";
    if (data && data.error) message = data.error;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}

let toastTimer = null;
function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    toast.hidden = true;
  }, 3000);
}

function showError(elementId, message) {
  const element = document.getElementById(elementId);
  if (!message) { element.hidden = true; element.textContent = ""; return; }
  element.textContent = message;
  element.hidden = false;
}

function showScreen(name) {
  const screens = document.querySelectorAll(".screen");
  for (let i = 0; i < screens.length; i++) { screens[i].classList.remove("active"); }
  const target = document.getElementById("screen-" + name);
  if (target) target.classList.add("active");
  // The top bar only appears once the player is logged in.
  const loggedInScreens = ["menu", "lobby", "battle", "store", "inventory", "account", "leaderboard"];
  document.getElementById("app-header").hidden = loggedInScreens.indexOf(name) === -1;
  window.scrollTo(0, 0);
}

function updateHeader() {
  if (currentAccount) document.getElementById("header-currency").textContent = currentAccount.currency;
}

function typeClass(type) {
  return "type-" + String(type).toLowerCase();
}

// ---------------------------------------------------------------------------
// Sound effects
// These are generated with the browser's own audio features, so there are no
// audio files to download and no extra libraries.
// ---------------------------------------------------------------------------

const soundPlayer = {
  enabled: localStorage.getItem("soundEnabled") !== "false",
  context: null,
  getContext: function () {
    if (!this.context) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.context = new AudioCtx();
    }
    if (this.context && this.context.state === "suspended") this.context.resume();
    return this.context;
  },
  tone: function (frequency, duration, waveType, delay, volume) {
    const context = this.getContext();
    if (!context) return;
    const oscillator = context.createOscillator();
    const gainNode = context.createGain();
    oscillator.type = waveType || "square";
    oscillator.frequency.value = frequency;
    const startTime = context.currentTime + (delay || 0);
    const peak = volume || 0.06;
    gainNode.gain.setValueAtTime(0.0001, startTime);
    gainNode.gain.exponentialRampToValueAtTime(peak, startTime + 0.012);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
    oscillator.connect(gainNode);
    gainNode.connect(context.destination);
    oscillator.start(startTime);
    oscillator.stop(startTime + duration + 0.03);
  },
  play: function (name) {
    if (!this.enabled) return;
    if (name === "click") {
      this.tone(520, 0.06, "square", 0, 0.04);
    } else if (name === "attack") {
      this.tone(320, 0.09, "sawtooth", 0, 0.06);
      this.tone(180, 0.1, "sawtooth", 0.07, 0.05);
    } else if (name === "damage") {
      this.tone(140, 0.14, "triangle", 0, 0.07);
    } else if (name === "heal") {
      this.tone(520, 0.1, "sine", 0, 0.05);
      this.tone(700, 0.12, "sine", 0.09, 0.05);
    } else if (name === "faint") {
      this.tone(300, 0.18, "sawtooth", 0, 0.06);
      this.tone(200, 0.2, "sawtooth", 0.16, 0.06);
      this.tone(120, 0.28, "sawtooth", 0.34, 0.06);
    } else if (name === "victory") {
      this.tone(523, 0.14, "square", 0, 0.06);
      this.tone(659, 0.14, "square", 0.14, 0.06);
      this.tone(784, 0.22, "square", 0.28, 0.06);
    } else if (name === "defeat") {
      this.tone(392, 0.16, "square", 0, 0.06);
      this.tone(311, 0.16, "square", 0.16, 0.06);
      this.tone(233, 0.28, "square", 0.32, 0.06);
    } else if (name === "buy") { this.tone(660, 0.08, "square", 0, 0.05); this.tone(880, 0.1, "square", 0.08, 0.05); }
  },
  updateButton: function () {
    const button = document.getElementById("btn-sound");
    button.textContent = this.enabled ? "Sound: On" : "Sound: Off";
    button.setAttribute("aria-pressed", this.enabled ? "true" : "false");
  },
  toggle: function () {
    this.enabled = !this.enabled;
    localStorage.setItem("soundEnabled", this.enabled ? "true" : "false");
    this.updateButton();
    if (this.enabled) this.play("click");
  },
};

// --- Login screen

function loadRememberedUsername() {
  const remember = localStorage.getItem("rememberUsername") === "true";
  const checkbox = document.getElementById("login-remember");
  checkbox.checked = remember;
  if (remember) {
    const savedName = localStorage.getItem("savedUsername") || "";
    document.getElementById("login-username").value = savedName;
  }
}

function saveRememberedUsername(username) {
  const checkbox = document.getElementById("login-remember");
  if (checkbox.checked) {
    localStorage.setItem("rememberUsername", "true");
    localStorage.setItem("savedUsername", username);
  } else { localStorage.setItem("rememberUsername", "false"); localStorage.removeItem("savedUsername"); }
}

async function doLogin() {
  const username = document.getElementById("login-username").value.trim();
  const password = document.getElementById("login-password").value;
  showError("login-error", "");
  if (username === "" || password === "") { showError("login-error", "Please enter both a username and a password."); return; }
  const button = document.getElementById("btn-login");
  button.disabled = true;
  try {
    const data = await api("/api/login", {
      method: "POST",
      body: { username: username, password: password },
    });
    sessionToken = data.token;
    sessionStorage.setItem(TOKEN_KEY, sessionToken);
    currentAccount = data.account;
    saveRememberedUsername(data.account.username);
    document.getElementById("login-password").value = "";
    soundPlayer.play("click");
    openMainMenu();
  } catch (error) {
    showError("login-error", error.message);
  } finally {
    button.disabled = false;
  }
}

// --- Account creation screen

let chosenStarter = "";

function buildStarterChoices() {
  const container = document.getElementById("starter-choices");
  container.innerHTML = "";
  const starterIds = ["charmander", "squirtle", "bulbasaur"];
  for (let i = 0; i < starterIds.length; i++) {
    const pokemon = pokemonById[starterIds[i]];
    if (!pokemon) continue;
    const card = document.createElement("button");
    card.type = "button";
    card.className = "starter-card";
    card.dataset.id = pokemon.id;
    const image = document.createElement("img");
    image.src = pokemon.sprite;
    image.alt = pokemon.name;
    const name = document.createElement("span");
    name.className = "starter-name";
    name.textContent = pokemon.name;
    const type = document.createElement("span");
    type.className = "type-badge " + typeClass(pokemon.type);
    type.textContent = pokemon.type;
    card.appendChild(image);
    card.appendChild(name);
    card.appendChild(type);
    card.onclick = function () {
      selectStarter(pokemon.id);
    };
    container.appendChild(card);
  }
}

function selectStarter(pokemonId) {
  chosenStarter = pokemonId;
  const cards = document.querySelectorAll(".starter-card");
  for (let i = 0; i < cards.length; i++) {
    if (cards[i].dataset.id === pokemonId) {
      cards[i].classList.add("selected");
    } else { cards[i].classList.remove("selected"); }
  }
  soundPlayer.play("click");
}

async function doCreateAccount() {
  const username = document.getElementById("create-username").value.trim();
  const password = document.getElementById("create-password").value;
  showError("create-error", "");
  if (username === "") { showError("create-error", "Please enter a username."); return; }
  if (password === "") { showError("create-error", "Please enter a password."); return; }
  if (chosenStarter === "") { showError("create-error", "Please choose a starter Pokemon."); return; }
  const button = document.getElementById("btn-create");
  button.disabled = true;
  try {
    const data = await api("/api/register", {
      method: "POST",
      body: { username: username, password: password, starter: chosenStarter },
    });
    sessionToken = data.token;
    sessionStorage.setItem(TOKEN_KEY, sessionToken);
    currentAccount = data.account;
    soundPlayer.play("victory");
    openMainMenu();
  } catch (error) {
    showError("create-error", error.message);
  } finally {
    button.disabled = false;
  }
}

// --- Main menu

function renderMenu() {
  if (!currentAccount) return;
  document.getElementById("menu-username").textContent = currentAccount.username;
  document.getElementById("menu-wins").textContent = currentAccount.wins;
  document.getElementById("menu-currency").textContent = currentAccount.currency;
  const starter = pokemonById[currentAccount.starterPokemon];
  if (starter) {
    const image = document.getElementById("menu-starter-sprite");
    image.src = starter.sprite;
    image.alt = starter.name;
  }
  updateHeader();
}

function openMainMenu() {
  renderMenu();
  showScreen("menu");
}

// --- Refreshing the account from the server

async function refreshAccount() {
  const data = await api("/api/me");
  currentAccount = data.account;
  updateHeader();
  return currentAccount;
}

// --- Store

function renderStore() {
  if (!currentAccount) return;
  document.getElementById("store-currency").textContent = currentAccount.currency;
  const itemsBox = document.getElementById("store-items");
  itemsBox.innerHTML = "";
  for (let i = 0; i < itemsList.length; i++) {
    const item = itemsList[i];
    const card = document.createElement("div");
    card.className = "card";
    const icon = document.createElement("div");
    icon.className = "item-icon";
    icon.textContent = item.icon;
    const title = document.createElement("div");
    title.className = "card-title";
    title.textContent = item.name;
    const description = document.createElement("p");
    description.className = "card-line";
    description.textContent = item.description;
    const price = document.createElement("p");
    price.className = "card-line card-price";
    price.textContent = "₽ " + item.price;
    const owned = currentAccount.inventory[item.id] || 0;
    const ownedLine = document.createElement("p");
    ownedLine.className = "card-line";
    ownedLine.textContent = "You own: " + owned;
    const buyButton = document.createElement("button");
    buyButton.className = "btn btn-primary";
    buyButton.textContent = "Buy";
    buyButton.onclick = function () {
      buyThing(item.id);
    };
    card.appendChild(icon);
    card.appendChild(title);
    card.appendChild(description);
    card.appendChild(price);
    card.appendChild(ownedLine);
    card.appendChild(buyButton);
    itemsBox.appendChild(card);
  }
  const pokemonBox = document.getElementById("store-pokemon");
  pokemonBox.innerHTML = "";
  const ids = Object.keys(pokemonById);
  for (let i = 0; i < ids.length; i++) {
    const pokemon = pokemonById[ids[i]];
    if (pokemon.starter) {
      continue; // starters are chosen at account creation
    }
    const card = document.createElement("div");
    card.className = "card";
    const head = document.createElement("div");
    head.className = "card-head";
    const image = document.createElement("img");
    image.src = pokemon.sprite;
    image.alt = pokemon.name;
    const info = document.createElement("div");
    const title = document.createElement("div");
    title.className = "card-title";
    title.textContent = pokemon.name;
    const typeBadge = document.createElement("span");
    typeBadge.className = "type-badge " + typeClass(pokemon.type);
    typeBadge.textContent = pokemon.type;
    info.appendChild(title);
    info.appendChild(typeBadge);
    head.appendChild(image);
    head.appendChild(info);
    const stats = document.createElement("p");
    stats.className = "card-line";
    stats.textContent = "HP " + pokemon.maxHp + " · Speed " + pokemon.speed;
    const price = document.createElement("p");
    price.className = "card-line card-price";
    price.textContent = "₽ " + pokemon.price;
    card.appendChild(head);
    card.appendChild(stats);
    card.appendChild(price);
    if (currentAccount.ownedPokemon.indexOf(pokemon.id) !== -1) {
      const ownedLabel = document.createElement("p");
      ownedLabel.className = "badge-owned";
      ownedLabel.textContent = "Owned";
      card.appendChild(ownedLabel);
    } else {
      const buyButton = document.createElement("button");
      buyButton.className = "btn btn-primary";
      buyButton.textContent = "Buy";
      buyButton.onclick = function () {
        buyThing(pokemon.id);
      };
      card.appendChild(buyButton);
    }
    pokemonBox.appendChild(card);
  }
}

async function buyThing(id) {
  showError("store-message", "");
  const messageBox = document.getElementById("store-message");
  messageBox.hidden = true;
  try {
    const data = await api("/api/store/buy", {
      method: "POST",
      body: { itemId: id },
    });
    currentAccount = data.account;
    soundPlayer.play("buy");
    messageBox.textContent = data.message;
    messageBox.className = "message-text";
    messageBox.hidden = false;
    renderStore();
    updateHeader();
  } catch (error) {
    messageBox.textContent = error.message;
    messageBox.className = "error-text";
    messageBox.hidden = false;
  }
}

// --- Inventory and team management

function renderInventory() {
  if (!currentAccount) return;
  // Current team at the top.
  const teamBox = document.getElementById("current-team");
  teamBox.innerHTML = "";
  for (let i = 0; i < currentAccount.team.length; i++) {
    const pokemon = pokemonById[currentAccount.team[i]];
    if (!pokemon) continue;
    const slot = document.createElement("div");
    slot.className = "team-slot";
    const image = document.createElement("img");
    image.src = pokemon.sprite;
    image.alt = pokemon.name;
    const label = document.createElement("span");
    label.textContent = pokemon.name;
    slot.appendChild(image);
    slot.appendChild(label);
    teamBox.appendChild(slot);
  }
  // Owned Pokemon with team buttons.
  const pokemonBox = document.getElementById("inventory-pokemon");
  pokemonBox.innerHTML = "";
  for (let i = 0; i < currentAccount.ownedPokemon.length; i++) {
    const pokemon = pokemonById[currentAccount.ownedPokemon[i]];
    if (!pokemon) continue;
    const onTeam = currentAccount.team.indexOf(pokemon.id) !== -1;
    const isStarter = pokemon.id === currentAccount.starterPokemon;
    const card = document.createElement("div");
    card.className = "card";
    const head = document.createElement("div");
    head.className = "card-head";
    const image = document.createElement("img");
    image.src = pokemon.sprite;
    image.alt = pokemon.name;
    const info = document.createElement("div");
    const title = document.createElement("div");
    title.className = "card-title";
    title.textContent = pokemon.name;
    const typeBadge = document.createElement("span");
    typeBadge.className = "type-badge " + typeClass(pokemon.type);
    typeBadge.textContent = pokemon.type;
    info.appendChild(title);
    info.appendChild(typeBadge);
    head.appendChild(image);
    head.appendChild(info);
    const stats = document.createElement("p");
    stats.className = "card-line";
    stats.textContent = "HP " + pokemon.maxHp + " · Speed " + pokemon.speed;
    card.appendChild(head);
    card.appendChild(stats);
    if (isStarter) {
      const starterLabel = document.createElement("p");
      starterLabel.className = "badge-owned";
      starterLabel.textContent = "Starter";
      card.appendChild(starterLabel);
    }
    const teamButton = document.createElement("button");
    teamButton.className = "btn";
    if (onTeam) {
      teamButton.textContent = "Remove from Team";
      if (isStarter) { teamButton.disabled = true; teamButton.title = "Your starter Pokemon always stays on the team."; }
    } else { teamButton.textContent = "Add to Team"; }
    teamButton.onclick = function () {
      toggleTeam(pokemon.id);
    };
    card.appendChild(teamButton);
    pokemonBox.appendChild(card);
  }
  // Battle items.
  const itemsBox = document.getElementById("inventory-items");
  itemsBox.innerHTML = "";
  for (let i = 0; i < itemsList.length; i++) {
    const item = itemsList[i];
    const quantity = currentAccount.inventory[item.id] || 0;
    const card = document.createElement("div");
    card.className = "card";
    const icon = document.createElement("div");
    icon.className = "item-icon";
    icon.textContent = item.icon;
    const title = document.createElement("div");
    title.className = "card-title";
    title.textContent = item.name;
    const description = document.createElement("p");
    description.className = "card-line";
    description.textContent = item.description;
    const amount = document.createElement("p");
    amount.className = "card-line card-price";
    amount.textContent = "Owned: " + quantity;
    card.appendChild(icon);
    card.appendChild(title);
    card.appendChild(description);
    card.appendChild(amount);
    itemsBox.appendChild(card);
  }
}

async function toggleTeam(pokemonId) {
  const team = currentAccount.team.slice();
  const position = team.indexOf(pokemonId);
  if (position !== -1) {
    if (pokemonId === currentAccount.starterPokemon) {
      showError("team-message", "Your starter Pokemon must stay on your team.");
      return;
    }
    if (team.length <= 1) { showError("team-message", "Your team must have at least one Pokemon."); return; }
    team.splice(position, 1);
  } else {
    if (team.length >= 3) { showError("team-message", "A team can only have three Pokemon."); return; }
    team.push(pokemonId);
  }
  try {
    const data = await api("/api/team", { method: "POST", body: { team: team } });
    currentAccount = data.account;
    soundPlayer.play("click");
    showError("team-message", "");
    const messageBox = document.getElementById("team-message");
    messageBox.className = "message-text";
    messageBox.textContent = "Team saved.";
    messageBox.hidden = false;
    renderInventory();
  } catch (error) {
    showError("team-message", error.message);
  }
}

// --- Account details

async function renderAccountDetails() {
  if (!currentAccount) return;
  const starter = pokemonById[currentAccount.starterPokemon];
  document.getElementById("account-username").textContent = currentAccount.username;
  document.getElementById("account-starter").textContent = starter ? starter.name : "-";
  document.getElementById("account-wins").textContent = currentAccount.wins;
  document.getElementById("account-losses").textContent = currentAccount.losses;
  document.getElementById("account-currency").textContent = currentAccount.currency;
  document.getElementById("account-owned").textContent = currentAccount.ownedPokemon.length;
  const totalBattles = currentAccount.wins + currentAccount.losses;
  let winRate = "-";
  if (totalBattles > 0) winRate = Math.round((currentAccount.wins / totalBattles) * 100) + "%";
  document.getElementById("account-winrate").textContent = winRate;
  const teamNames = [];
  for (let i = 0; i < currentAccount.team.length; i++) {
    const pokemon = pokemonById[currentAccount.team[i]];
    if (pokemon) teamNames.push(pokemon.name);
  }
  document.getElementById("account-team").textContent = teamNames.join(", ");
  // The rank comes from the same leaderboard the Leaderboards screen uses.
  try {
    const data = await api("/api/leaderboard");
    document.getElementById("account-rank").textContent = "#" + data.myRank;
  } catch (error) {
    document.getElementById("account-rank").textContent = "Unavailable";
  }
}

// --- Leaderboard

async function loadLeaderboard() {
  const body = document.getElementById("leaderboard-body");
  body.innerHTML = "";
  try {
    const data = await api("/api/leaderboard");
    for (let i = 0; i < data.rows.length; i++) {
      const row = data.rows[i];
      const tr = document.createElement("tr");
      if (row.username === currentAccount.username) tr.className = "my-row";
      const rankCell = document.createElement("td");
      rankCell.textContent = row.rank;
      const nameCell = document.createElement("td");
      nameCell.textContent = row.username;
      const winsCell = document.createElement("td");
      winsCell.textContent = row.wins;
      tr.appendChild(rankCell);
      tr.appendChild(nameCell);
      tr.appendChild(winsCell);
      body.appendChild(tr);
    }
  } catch (error) {
    showToast(error.message);
  }
}

// --- Logging out and going back to the main menu

// If the player is in an unfinished battle, battle.js needs to sort that out
// first (either a forfeit or a cancelled computer battle). This returns false
// when the player decides not to leave.
async function leaveBattleIfNeeded() {
  if (typeof isInActiveBattle === "function" && isInActiveBattle()) return await confirmForfeitAndLeave();
  return true;
}

async function goToMainMenu() {
  const mayLeave = await leaveBattleIfNeeded();
  if (!mayLeave) return;
  if (typeof stopBattlePolling === "function") stopBattlePolling();
  try {
    await refreshAccount();
  } catch (error) {
    // We can still show the menu with the data we already have.
  }
  renderMenu();
  showScreen("menu");
}

async function doLogout() {
  const mayLeave = await leaveBattleIfNeeded();
  if (!mayLeave) return;
  if (typeof stopBattlePolling === "function") stopBattlePolling();
  try {
    await api("/api/logout", { method: "POST" });
  } catch (error) {
    // The server did not confirm the logout, so we must not pretend it worked.
    showToast("Could not log out: " + error.message);
    return;
  }
  sessionToken = "";
  sessionStorage.removeItem(TOKEN_KEY);
  currentAccount = null;
  // Clear the game screens and go back to a clean login form.
  document.getElementById("login-password").value = "";
  loadRememberedUsername();
  showError("login-error", "");
  showScreen("login");
}

// --- Starting up

async function loadGameData() {
  const pokemonResponse = await fetch("/api/pokemon");
  const pokemonData = await pokemonResponse.json();
  pokemonById = {};
  for (let i = 0; i < pokemonData.pokemon.length; i++) { pokemonById[pokemonData.pokemon[i].id] = pokemonData.pokemon[i]; }
  const itemsResponse = await fetch("/api/items");
  const itemsData = await itemsResponse.json();
  itemsList = itemsData.items;
}

async function startApp() {
  soundPlayer.updateButton();
  loadRememberedUsername();
  try {
    await loadGameData();
  } catch (error) {
    showError("login-error", "Could not load game data. Please refresh the page.");
    return;
  }
  buildStarterChoices();
  // If this tab already has a session, go straight back into the game.
  if (sessionToken) {
    try {
      const data = await api("/api/me");
      currentAccount = data.account;
      openMainMenu();
      return;
    } catch (error) {
      sessionToken = "";
      sessionStorage.removeItem(TOKEN_KEY);
    }
  }
  showScreen("login");
}

// --- Wiring up buttons

document.getElementById("btn-login").onclick = doLogin;
document.getElementById("btn-go-create").onclick = function () {
  showError("create-error", "");
  showScreen("create");
};
document.getElementById("btn-create").onclick = doCreateAccount;
document.getElementById("btn-back-login").onclick = function () {
  showError("create-error", "");
  showScreen("login");
};

document.getElementById("login-password").addEventListener("keydown", function (event) {
  if (event.key === "Enter") doLogin();
});
document.getElementById("create-password").addEventListener("keydown", function (event) {
  if (event.key === "Enter") doCreateAccount();
});

document.getElementById("login-remember").addEventListener("change", function () {
  if (!this.checked) { localStorage.removeItem("savedUsername"); localStorage.setItem("rememberUsername", "false"); }
});

document.getElementById("btn-main-menu").onclick = goToMainMenu;
document.getElementById("btn-logout").onclick = doLogout;
document.getElementById("btn-sound").onclick = function () {
  soundPlayer.toggle();
};

document.getElementById("btn-computer-battle").onclick = async function () {
  soundPlayer.play("click");
  try {
    const data = await api("/api/battle/computer", { method: "POST" });
    if (typeof startBattle === "function") startBattle(data.battleId);
  } catch (error) {
    showToast(error.message);
  }
};

document.getElementById("btn-live-battle").onclick = function () {
  soundPlayer.play("click");
  document.getElementById("room-waiting").hidden = true;
  showError("lobby-error", "");
  showScreen("lobby");
};

document.getElementById("btn-leaderboard").onclick = function () {
  soundPlayer.play("click");
  loadLeaderboard();
  showScreen("leaderboard");
};

document.getElementById("btn-account").onclick = async function () {
  soundPlayer.play("click");
  try {
    await refreshAccount();
  } catch (error) {
    showToast(error.message);
    return;
  }
  await renderAccountDetails();
  showScreen("account");
};

document.getElementById("btn-inventory").onclick = async function () {
  soundPlayer.play("click");
  try {
    await refreshAccount();
  } catch (error) {
    showToast(error.message);
    return;
  }
  showError("team-message", "");
  renderInventory();
  showScreen("inventory");
};

document.getElementById("btn-store").onclick = async function () {
  soundPlayer.play("click");
  try {
    await refreshAccount();
  } catch (error) {
    showToast(error.message);
    return;
  }
  const messageBox = document.getElementById("store-message");
  messageBox.hidden = true;
  renderStore();
  showScreen("store");
};

document.getElementById("join-code").addEventListener("input", function () {
  this.value = this.value.toUpperCase();
});

startApp();
