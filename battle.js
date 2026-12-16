// Pokemon Battle Arena - battle screen and PvP lobby
// This file handles the live battle screen: polling the server for the latest
// battle state, showing animations, and sending the player's chosen action.
// All of the actual game rules live on the server in server.js.

// --- State used by this file

let currentBattleId = null;
let battleState = null; // the most recent battle state from the server
let battlePollTimer = null;
let roomPollTimer = null;
let currentRoomCode = null;

let lastEventId = 0; // the last battle event we have already shown
let eventQueue = []; // events waiting to be animated
let playingEvents = false;
let actionPending = false;
let resultShown = false;
let controlsSignature = ""; // used to avoid rebuilding the move buttons needlessly

// --- Starting and stopping a battle

function startBattle(battleId) {
  stopBattlePolling();
  currentBattleId = battleId;
  battleState = null;
  lastEventId = 0;
  eventQueue = [];
  playingEvents = false;
  actionPending = false;
  resultShown = false;
  controlsSignature = "";
  document.getElementById("battle-log").innerHTML = "";
  document.getElementById("battle-result").hidden = true;
  document.getElementById("battle-controls").hidden = false;
  // Clear any leftover animation classes from a previous battle.
  const resetSprites = ["me-sprite", "opp-sprite"];
  for (let i = 0; i < resetSprites.length; i++) {
    const sprite = document.getElementById(resetSprites[i]);
    sprite.classList.remove("fainted", "attack-right", "attack-left", "hit-flash", "send-out");
  }
  closeSubpanels();
  showBattleStatusMessage("Loading battle...");
  showScreen("battle");
  pollBattle();
  battlePollTimer = setInterval(pollBattle, 1500);
}

// Stops all background polling. Called when the player leaves the battle
// or the lobby so we never keep asking the server for nothing.
function stopBattlePolling() {
  if (battlePollTimer) { clearInterval(battlePollTimer); battlePollTimer = null; }
  stopRoomPolling();
  currentBattleId = null;
  eventQueue = [];
  playingEvents = false;
}

// --- Polling the server

async function pollBattle() {
  if (!currentBattleId) return;
  const battleId = currentBattleId;
  try {
    const data = await api("/api/battle/" + battleId);
    if (currentBattleId !== battleId) {
      return; // the player left while we were waiting
    }
    applyBattleUpdate(data.battle);
  } catch (error) {
    if (currentBattleId !== battleId) return;
    if (error.status === 404) { showBattleStatusMessage("This battle no longer exists."); stopBattlePolling(); return; }
    if (error.network) {
      // A lost connection is NOT a forfeit. We just tell the player and
      // keep trying, so their battle is not ended unfairly.
      showBattleStatusMessage("Connection problem. Trying to reconnect...");
      return;
    }
    showBattleStatusMessage(error.message);
  }
}

function applyBattleUpdate(view) {
  battleState = view;
  // Find any events we have not animated yet.
  const newEvents = [];
  for (let i = 0; i < view.events.length; i++) { if (view.events[i].id > lastEventId) newEvents.push(view.events[i]); }
  if (newEvents.length > 0) {
    // Record the newest event as soon as it is queued. If a poll arrives while
    // the animations are still playing, the same events are not queued twice.
    lastEventId = newEvents[newEvents.length - 1].id;
    eventQueue = eventQueue.concat(newEvents);
    if (!playingEvents) playNextEvent();
  } else { renderBattle(view); }
}

// --- Playing battle events one at a time so the animations make sense

function playNextEvent() {
  if (eventQueue.length === 0) { playingEvents = false; renderBattle(battleState); return; }
  playingEvents = true;
  const event = eventQueue.shift();
  addLogLine(event.text);
  animateEvent(event);
  let delay = 650;
  if (event.kind === "move") {
    delay = 900;
  } else if (event.kind === "faint") {
    delay = 700;
  } else if (event.kind === "end") { delay = 400; }
  setTimeout(playNextEvent, delay);
}

function addLogLine(text) {
  const log = document.getElementById("battle-log");
  const line = document.createElement("p");
  line.textContent = text;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

// --- Animations

// Adds a one-shot animation class and takes it off again when the animation
// has finished. Leftover classes would otherwise block the next animation,
// because the browser only applies one "animation" value per element.
function playAnimation(element, className, durationMs) {
  element.classList.remove(className);
  void element.offsetWidth; // restart the animation from the beginning
  element.classList.add(className);
  setTimeout(function () {
    element.classList.remove(className);
  }, durationMs);
}

function animateEvent(event) {
  if (!battleState) return;
  const mySide = battleState.mySide;
  const meSprite = document.getElementById("me-sprite");
  const oppSprite = document.getElementById("opp-sprite");
  if (event.kind === "move") {
    // Animation 1: the attacker moves toward the opponent and back.
    const attackerIsMe = event.side === mySide;
    const attackerSprite = attackerIsMe ? meSprite : oppSprite;
    attackerSprite.classList.remove("attack-right", "attack-left");
    playAnimation(
      attackerSprite,
      attackerIsMe ? "attack-right" : "attack-left",
      450
    );
    soundPlayer.play("attack");
    // The defender reacts slightly after the attacker starts moving.
    const targetIsMe = event.targetSide === mySide;
    const defenderSprite = targetIsMe ? meSprite : oppSprite;
    const targetHp = event.targetHp;
    const targetMaxHp = event.targetMaxHp;
    setTimeout(function () {
      soundPlayer.play("damage");
      // Extra animation: flash the defender on a super effective hit.
      if (event.effective > 1) playAnimation(defenderSprite, "hit-flash", 420);
      // Extra animation: floating damage number.
      showDamageNumber(targetIsMe, event.damage);
      // Animation 2: the HP bar drains smoothly (the CSS transition does it).
      if (targetIsMe) {
        setHpDisplay("me-hpbar", "me-hptext", targetHp, targetMaxHp);
      } else { setHpDisplay("opp-hpbar", "opp-hptext", targetHp, targetMaxHp); }
    }, 200);
  } else if (event.kind === "faint") {
    // Animation 3: the fainted Pokemon fades out and sinks down.
    soundPlayer.play("faint");
    const sprite = event.side === mySide ? meSprite : oppSprite;
    sprite.classList.add("fainted");
  } else if (event.kind === "switch") {
    const isMe = event.side === mySide;
    const sprite = isMe ? meSprite : oppSprite;
    const pokemon = pokemonById[event.toId];
    if (pokemon) {
      sprite.classList.remove("fainted", "attack-right", "attack-left", "hit-flash", "send-out");
      sprite.src = isMe ? pokemon.spriteBack : pokemon.sprite;
      sprite.alt = pokemon.name;
      playAnimation(sprite, "send-out", 480);
      // Update the name and type tags for that side straight away.
      const nameEl = document.getElementById(isMe ? "me-name" : "opp-name");
      const typeEl = document.getElementById(isMe ? "me-type" : "opp-type");
      nameEl.textContent = pokemon.name;
      typeEl.textContent = pokemon.type;
      typeEl.className = "type-badge " + typeClass(pokemon.type);
    }
    soundPlayer.play("click");
  } else if (event.kind === "item") {
    soundPlayer.play("heal");
    if (event.side === mySide) {
      setHpDisplay("me-hpbar", "me-hptext", event.targetHp, event.targetMaxHp);
    } else { setHpDisplay("opp-hpbar", "opp-hptext", event.targetHp, event.targetMaxHp); }
  } else if (event.kind === "sendout") {
    const isMe = event.side === mySide;
    const sprite = isMe ? meSprite : oppSprite;
    playAnimation(sprite, "send-out", 480);
  }
}

function showDamageNumber(isMe, amount) {
  const fighter = document.querySelector(isMe ? ".fighter-me" : ".fighter-opp");
  if (!fighter) return;
  const number = document.createElement("div");
  number.className = "damage-number";
  number.textContent = "-" + amount;
  number.style.top = "18px";
  number.style.left = isMe ? "58%" : "18%";
  fighter.appendChild(number);
  setTimeout(function () {
    number.remove();
  }, 950);
}

function setHpDisplay(barId, textId, hp, maxHp) {
  const bar = document.getElementById(barId);
  const text = document.getElementById(textId);
  let ratio = 0;
  if (maxHp > 0) ratio = hp / maxHp;
  bar.style.width = ratio * 100 + "%";
  bar.classList.remove("hp-mid", "hp-low");
  if (ratio <= 0.2) {
    bar.classList.add("hp-low");
  } else if (ratio <= 0.5) { bar.classList.add("hp-mid"); }
  text.textContent = hp + " / " + maxHp + " HP";
}

// --- Drawing the whole battle screen

function renderBattle(view) {
  if (!view) return;
  const me = view.me;
  const opp = view.opp;
  const mePokemon = me.team[me.active];
  const oppPokemon = opp.team[opp.active];
  document.getElementById("battle-mode-label").textContent =
    view.mode === "computer" ? "Computer Battle" : "Live Battle";
  document.getElementById("battle-turn-label").textContent = "Turn " + view.turn;
  // --- opponent side ---
  if (oppPokemon) {
    document.getElementById("opp-name").textContent = oppPokemon.name;
    const oppType = document.getElementById("opp-type");
    oppType.textContent = oppPokemon.type;
    oppType.className = "type-badge " + typeClass(oppPokemon.type);
    document.getElementById("opp-trainer").textContent = opp.username;
    setHpDisplay("opp-hpbar", "opp-hptext", oppPokemon.hp, oppPokemon.maxHp);
    setSprite(document.getElementById("opp-sprite"), oppPokemon.id, false, oppPokemon.fainted);
  }
  // --- player side ---
  if (mePokemon) {
    document.getElementById("me-name").textContent = mePokemon.name;
    const meType = document.getElementById("me-type");
    meType.textContent = mePokemon.type;
    meType.className = "type-badge " + typeClass(mePokemon.type);
    document.getElementById("me-trainer").textContent = me.username;
    setHpDisplay("me-hpbar", "me-hptext", mePokemon.hp, mePokemon.maxHp);
    setSprite(document.getElementById("me-sprite"), mePokemon.id, true, mePokemon.fainted);
  }
  renderTeamPips(view);
  const controls = document.getElementById("battle-controls");
  const resultPanel = document.getElementById("battle-result");
  if (view.status !== "active") {
    controls.hidden = true;
    resultPanel.hidden = false;
    showBattleStatusMessage("Battle over.");
    if (!resultShown) { resultShown = true; showBattleResult(view); }
    // The battle cannot change any more, so stop asking the server.
    if (battlePollTimer) { clearInterval(battlePollTimer); battlePollTimer = null; }
    return;
  }
  controls.hidden = false;
  resultPanel.hidden = true;
  renderBattleControls(view);
}

function setSprite(image, pokemonId, isMe, fainted) {
  const pokemon = pokemonById[pokemonId];
  if (!pokemon) return;
  const wanted = isMe ? pokemon.spriteBack : pokemon.sprite;
  if (image.getAttribute("src") !== wanted) { image.src = wanted; image.alt = pokemon.name; }
  if (fainted) {
    image.classList.add("fainted");
  } else { image.classList.remove("fainted"); }
}

function renderTeamPips(view) {
  const box = document.getElementById("battle-team");
  box.innerHTML = "";
  const me = view.me;
  for (let i = 0; i < me.team.length; i++) {
    const pokemon = me.team[i];
    const pip = document.createElement("div");
    pip.className = "team-pip";
    if (pokemon.fainted) pip.classList.add("is-fainted");
    if (i === me.active) pip.classList.add("is-active");
    const data = pokemonById[pokemon.id];
    if (data) {
      const image = document.createElement("img");
      image.src = data.sprite;
      image.alt = pokemon.name;
      pip.appendChild(image);
    }
    const name = document.createElement("div");
    name.textContent = pokemon.name;
    const hp = document.createElement("div");
    hp.textContent = pokemon.hp + "/" + pokemon.maxHp;
    pip.appendChild(name);
    pip.appendChild(hp);
    box.appendChild(pip);
  }
}

function renderBattleControls(view) {
  const mePokemon = view.me.team[view.me.active];
  const mustReplace = view.phase === "replace" && mePokemon && mePokemon.fainted;
  const canAct = view.phase === "choose" && !view.myActionSubmitted;
  // Status message under the battle log.
  let message = "Turn " + view.turn + " - choose an action.";
  if (view.phase === "finished") {
    message = "Battle over.";
  } else if (mustReplace) {
    message = "Choose your next Pokemon!";
  } else if (view.phase === "replace") {
    message = "Waiting for your opponent to send out a Pokemon...";
  } else if (view.myActionSubmitted) { message = "Waiting for your opponent..."; }
  showBattleStatusMessage(message);
  // The screen is redrawn every time we poll the server. Rebuilding the move
  // buttons every time could interrupt a click, so we only rebuild them when
  // something that actually affects them has changed.
  const signature = JSON.stringify({
    turn: view.turn,
    phase: view.phase,
    submitted: view.myActionSubmitted,
    active: view.me.active,
    pp: mePokemon ? mePokemon.moves.map(function (move) { return move.pp; }) : [],
  });
  if (signature !== controlsSignature) { controlsSignature = signature; renderMoveButtons(view, canAct); }
  document.getElementById("btn-open-switch").disabled = !canAct;
  document.getElementById("btn-open-items").disabled = !canAct;
  document.getElementById("btn-forfeit").disabled = false;
  if (mustReplace) {
    openSwitchPanel(true);
  } else if (!canAct) { closeSubpanels(); }
}

function renderMoveButtons(view, canAct) {
  const box = document.getElementById("move-buttons");
  box.innerHTML = "";
  const active = view.me.team[view.me.active];
  if (!active) return;
  let anyUsableMove = false;
  for (let i = 0; i < active.moves.length; i++) {
    const move = active.moves[i];
    if (move.pp > 0) anyUsableMove = true;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "move-btn move-" + String(move.type).toLowerCase();
    const name = document.createElement("span");
    name.className = "move-name";
    name.textContent = move.name;
    const meta = document.createElement("span");
    meta.className = "move-meta";
    meta.textContent =
      move.type + " - " + move.power + " power - " + move.pp + "/" + move.maxPp + " PP";
    button.appendChild(name);
    button.appendChild(meta);
    if (move.pp <= 0 || !canAct) button.disabled = true;
    button.onclick = function () {
      submitAction({ type: "move", moveIndex: i });
    };
    box.appendChild(button);
  }
  // If every move is out of PP the player can use Struggle instead, so a
  // battle can never get stuck.
  if (!anyUsableMove) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "move-btn move-normal";
    const name = document.createElement("span");
    name.className = "move-name";
    name.textContent = "Struggle";
    const meta = document.createElement("span");
    meta.className = "move-meta";
    meta.textContent = "Normal - 25 power - no PP needed";
    button.appendChild(name);
    button.appendChild(meta);
    if (!canAct) button.disabled = true;
    button.onclick = function () {
      submitAction({ type: "struggle" });
    };
    box.appendChild(button);
  }
}

function showBattleStatusMessage(message) {
  document.getElementById("battle-status").textContent = message;
}

// --- Switch and item panels

function closeSubpanels() {
  const switchPanel = document.getElementById("switch-panel");
  const itemPanel = document.getElementById("item-panel");
  switchPanel.hidden = true;
  switchPanel.innerHTML = "";
  switchPanel.dataset.forced = "false";
  itemPanel.hidden = true;
  itemPanel.innerHTML = "";
}

function openSwitchPanel(forced) {
  const panel = document.getElementById("switch-panel");
  if (forced && !panel.hidden && panel.dataset.forced === "true") {
    return; // already showing the required switch list
  }
  panel.innerHTML = "";
  panel.dataset.forced = forced ? "true" : "false";
  const heading = document.createElement("h4");
  heading.textContent = forced ? "Choose a Pokemon to send out" : "Switch to which Pokemon?";
  panel.appendChild(heading);
  const list = document.createElement("div");
  list.className = "subpanel-list";
  const me = battleState.me;
  for (let i = 0; i < me.team.length; i++) {
    const pokemon = me.team[i];
    const button = document.createElement("button");
    button.type = "button";
    button.className = "option-btn";
    button.textContent = pokemon.name + " - " + pokemon.hp + "/" + pokemon.maxHp + " HP";
    if (pokemon.fainted || i === me.active) button.disabled = true;
    button.onclick = function () {
      submitAction({ type: "switch", index: i });
    };
    list.appendChild(button);
  }
  panel.appendChild(list);
  panel.hidden = false;
  document.getElementById("item-panel").hidden = true;
}

function openItemPanel() {
  const panel = document.getElementById("item-panel");
  if (!panel.hidden) { panel.hidden = true; return; }
  panel.innerHTML = "";
  const heading = document.createElement("h4");
  heading.textContent = "Use which item?";
  panel.appendChild(heading);
  const list = document.createElement("div");
  list.className = "subpanel-list";
  const inventory = battleState.inventory;
  for (let i = 0; i < itemsList.length; i++) {
    const item = itemsList[i];
    const amount = inventory[item.id] || 0;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "option-btn";
    button.textContent = item.icon + " " + item.name + " (x" + amount + ")";
    if (amount <= 0) button.disabled = true;
    button.onclick = function () {
      submitAction({ type: "item", item: item.id });
    };
    list.appendChild(button);
  }
  panel.appendChild(list);
  panel.hidden = false;
  document.getElementById("switch-panel").hidden = true;
}

// --- Sending an action to the server

async function submitAction(action) {
  if (!currentBattleId || actionPending) return;
  actionPending = true;
  const battleId = currentBattleId;
  const body = { action: action };
  if (battleState && battleState.phase === "choose") body.turn = battleState.turn;
  try {
    await api("/api/battle/" + battleId + "/action", { method: "POST", body: body });
    if (currentBattleId !== battleId) return;
    closeSubpanels();
    await pollBattle();
  } catch (error) {
    showToast(error.message);
  } finally {
    actionPending = false;
  }
}

// --- Battle result

function showBattleResult(view) {
  const title = document.getElementById("battle-result-title");
  const text = document.getElementById("battle-result-text");
  if (view.status === "disrupted") {
    title.textContent = "Battle Interrupted";
    text.textContent =
      "The battle ended because a player lost their connection. No win, loss or currency was recorded.";
    soundPlayer.play("defeat");
  } else if (view.status === "cancelled") {
    title.textContent = "Battle Cancelled";
    text.textContent = "You left the computer battle, so it was cancelled with no reward.";
  } else if (view.winner === null) {
    title.textContent = "Draw";
    text.textContent = "Both teams fainted at the same time. No rewards were given.";
  } else if (view.winner === view.mySide) {
    title.textContent = "Victory!";
    text.textContent = "You won the battle and earned 100 currency.";
    soundPlayer.play("victory");
  } else {
    title.textContent = "Defeat!";
    text.textContent = "All of your Pokemon fainted. No currency was earned this time.";
    soundPlayer.play("defeat");
  }
  // Wins and currency may have changed, so refresh the account quietly.
  refreshAccount().then(function () {
      renderMenu();
    }).catch(function () {
      // Not important - the menu will refresh next time it is opened.
    });
}

// --- Forfeiting

// Sends an explicit forfeit to the server. This is only used when the player
// really did choose to leave, never because a request failed.
async function forfeitNow() {
  const battleId = currentBattleId;
  if (!battleId) return true;
  try {
    await api("/api/battle/" + battleId + "/forfeit", { method: "POST" });
    return true;
  } catch (error) {
    showToast("Could not forfeit: " + error.message);
    return false;
  }
}

function isInActiveBattle() {
  return (
    currentBattleId !== null &&
    battleState !== null &&
    battleState.status === "active"
  );
}

// Used by the Main Menu and Logout buttons. Returns false if the player
// changed their mind or the forfeit could not be sent.
async function confirmForfeitAndLeave() {
  if (!battleState || battleState.status !== "active") return true;
  let message = "You are in a live battle. Leaving will forfeit it, count as a loss, and give your opponent the win. Continue?";
  if (battleState.mode === "computer") message = "You are in a computer battle. Leaving will cancel it with no rewards. Continue?";
  const agreed = confirm(message);
  if (!agreed) return false;
  return await forfeitNow();
}

// --- PvP lobby

function showLobbyError(message) {
  showError("lobby-error", message);
}

async function createRoom() {
  showLobbyError("");
  try {
    const data = await api("/api/rooms/create", { method: "POST" });
    currentRoomCode = data.code;
    document.getElementById("room-code-display").textContent = data.code;
    document.getElementById("room-waiting").hidden = false;
    document.getElementById("btn-create-room").disabled = true;
    soundPlayer.play("click");
    startRoomPolling();
  } catch (error) {
    showLobbyError(error.message);
  }
}

function startRoomPolling() {
  stopRoomPolling();
  roomPollTimer = setInterval(async function () {
    if (!currentRoomCode) return;
    const code = currentRoomCode;
    try {
      const data = await api("/api/rooms/" + code);
      if (currentRoomCode !== code) return;
      if (data.battleId) {
        // Somebody joined - the battle can start.
        stopRoomPolling();
        document.getElementById("room-waiting").hidden = true;
        document.getElementById("btn-create-room").disabled = false;
        startBattle(data.battleId);
      }
    } catch (error) {
      stopRoomPolling();
      currentRoomCode = null;
      document.getElementById("room-waiting").hidden = true;
      document.getElementById("btn-create-room").disabled = false;
      showLobbyError(error.message);
    }
  }, 1500);
}

function stopRoomPolling() {
  if (roomPollTimer) { clearInterval(roomPollTimer); roomPollTimer = null; }
}

async function joinRoom() {
  const input = document.getElementById("join-code");
  const code = input.value.trim().toUpperCase();
  showLobbyError("");
  if (code === "") { showLobbyError("Please enter a room code."); return; }
  const button = document.getElementById("btn-join-room");
  button.disabled = true;
  try {
    const data = await api("/api/rooms/join", { method: "POST", body: { code: code } });
    stopRoomPolling();
    currentRoomCode = null;
    startBattle(data.battleId);
  } catch (error) {
    showLobbyError(error.message);
  } finally {
    button.disabled = false;
  }
}

async function cancelRoom() {
  const code = currentRoomCode;
  stopRoomPolling();
  currentRoomCode = null;
  document.getElementById("room-waiting").hidden = true;
  document.getElementById("btn-create-room").disabled = false;
  if (code) {
    try {
      await api("/api/rooms/cancel", { method: "POST", body: { code: code } });
    } catch (error) {
      // Nothing important to do here - the room is cleaned up on the server.
    }
  }
}

// --- Wiring up buttons

document.getElementById("btn-create-room").onclick = createRoom;
document.getElementById("btn-join-room").onclick = joinRoom;
document.getElementById("btn-cancel-room").onclick = cancelRoom;

document.getElementById("join-code").addEventListener("keydown", function (event) {
  if (event.key === "Enter") joinRoom();
});

document.getElementById("btn-open-switch").onclick = function () {
  openSwitchPanel(false);
};

document.getElementById("btn-open-items").onclick = function () {
  openItemPanel();
};

document.getElementById("btn-forfeit").onclick = async function () {
  if (!currentBattleId) return;
  let message = "Forfeit this battle? Your opponent will win and you will get a loss.";
  if (battleState && battleState.mode === "computer") message = "Leave this computer battle? It will be cancelled with no reward.";
  if (!confirm(message)) return;
  const wasComputerBattle = battleState && battleState.mode === "computer";
  const left = await forfeitNow();
  if (left) {
    stopBattlePolling();
    await goToMainMenu();
    showToast(
      wasComputerBattle
        ? "Computer battle cancelled. No win or loss was recorded."
        : "You forfeited the battle. Your opponent wins."
    );
  }
};

document.getElementById("btn-battle-menu").onclick = function () {
  stopBattlePolling();
  goToMainMenu();
};
