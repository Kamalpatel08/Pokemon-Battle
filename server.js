// Pokemon Battle Website - server
// Uses Node.js + Express only (plus Node's built in fs and crypto modules).
// All battles are resolved here on the server ("server authority").
// Account data is saved in data/accounts.json.

const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// --- Pokemon data

const POKEMON_FILE = path.join(__dirname, "data", "pokemon.json");
const POKEMON = JSON.parse(fs.readFileSync(POKEMON_FILE, "utf8"));

// A quick lookup table so we can find a Pokemon by its id.
const POKEMON_BY_ID = {};
for (let i = 0; i < POKEMON.length; i++) { POKEMON_BY_ID[POKEMON[i].id] = POKEMON[i]; }

const STARTER_IDS = ["charmander", "squirtle", "bulbasaur"];

// Items that can be bought in the store and used in battle.
const ITEMS = [
  { id: "potion", name: "Potion", price: 50, heal: 30, description: "Restores 30 HP to your active Pokemon.", icon: "🍶" },
  { id: "superpotion", name: "Super Potion", price: 100, heal: 60, description: "Restores 60 HP to your active Pokemon.", icon: "🧪" },
  { id: "xspeed", name: "X Speed", price: 100, speedBoost: 20, description: "Raises your active Pokemon's Speed by 20 for the rest of the battle.", icon: "⚡" },
];

const ITEM_BY_ID = {};
for (let i = 0; i < ITEMS.length; i++) { ITEM_BY_ID[ITEMS[i].id] = ITEMS[i]; }

// Type advantage chart. Damage multiplier for a move type against a target type.
const TYPE_CHART = {
  Fire: { Fire: 1, Water: 0.5, Grass: 2 },
  Water: { Fire: 2, Water: 1, Grass: 0.5 },
  Grass: { Fire: 0.5, Water: 2, Grass: 1 },
  Normal: { Fire: 1, Water: 1, Grass: 1 },
};

function typeMultiplier(attackType, defenderType) {
  const row = TYPE_CHART[attackType];
  if (!row) return 1;
  const value = row[defenderType];
  if (typeof value === "number") return value;
  return 1;
}

// --- Account file storage

const DATA_DIR = path.join(__dirname, "data");
const ACCOUNTS_FILE = path.join(DATA_DIR, "accounts.json");

// Loads all accounts from the JSON file. Returns an empty object if the file
// does not exist yet (for example on a brand new deployment).
function loadAccounts() {
  try {
    const text = fs.readFileSync(ACCOUNTS_FILE, "utf8");
    return JSON.parse(text);
  } catch (error) {
    if (error.code === "ENOENT") {
      return {};
    }
    console.error("Could not read accounts.json:", error.message);
    return {};
  }
}

// Saves all accounts. We write to a temporary file first and then rename it,
// so a crash in the middle of a write cannot leave a half written JSON file.
function saveAccounts() {
  const tempFile = ACCOUNTS_FILE + ".tmp";
  fs.writeFileSync(tempFile, JSON.stringify(accounts, null, 2));
  fs.renameSync(tempFile, ACCOUNTS_FILE);
}

let accounts = loadAccounts();

// --- Passwords and sessions

// Passwords are never stored in plain text. We store "salt:hash" where the
// hash comes from Node's built in scrypt function.
function createPasswordRecord(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 32).toString("hex");
  return salt + ":" + hash;
}

function passwordMatches(password, record) {
  try {
    const parts = record.split(":");
    const salt = parts[0];
    const storedHash = parts[1];
    const testHash = crypto.scryptSync(password, salt, 32).toString("hex");
    return crypto.timingSafeEqual(
      Buffer.from(testHash, "hex"),
      Buffer.from(storedHash, "hex")
    );
  } catch (error) {
    return false;
  }
}

// Logged in users are kept in memory: token -> username.
// The browser stores only the token, never the password.
const sessions = {};

function makeSessionFor(username) {
  const token = crypto.randomBytes(24).toString("hex");
  sessions[token] = username;
  return token;
}

// Middleware that protects routes which need a logged in player.
// The username always comes from the session, never from the request body.
function requireLogin(req, res, next) {
  const token = req.headers["x-session-token"];
  const username = sessions[token];
  if (!username || !accounts[username]) {
    return res.status(401).json({ error: "You are not logged in." });
  }
  req.username = username;
  next();
}

// The version of an account that is safe to send to the browser.
// It never includes the password hash.
function publicAccount(username) {
  const account = accounts[username];
  return {
    username: account.username,
    starterPokemon: account.starterPokemon,
    ownedPokemon: account.ownedPokemon,
    team: account.team,
    wins: account.wins,
    losses: account.losses,
    currency: account.currency,
    inventory: account.inventory,
  };
}

// --- Battle state (kept in memory, one entry per running battle)

const battles = {}; // battleId -> battle
const rooms = {}; // room code -> room
const activeBattle = {}; // username -> battleId ("one battle at a time")
const hostRoom = {}; // username -> room code they are waiting in

let eventCounter = 0;

function pushEvent(battle, event) {
  eventCounter = eventCounter + 1;
  event.id = eventCounter;
  battle.events.push(event);
  return event;
}

// Turns a Pokemon from pokemon.json into a fresh battle copy with full HP
// and full PP. Temporary changes (damage, used PP, speed boosts) only ever
// happen to this copy, which is thrown away when the battle ends.
function makeBattlePokemon(pokemonId) {
  const base = POKEMON_BY_ID[pokemonId];
  const moves = [];
  for (let i = 0; i < base.moves.length; i++) {
    const move = base.moves[i];
    moves.push({ name: move.name, type: move.type, power: move.power, pp: move.maxPp, maxPp: move.maxPp });
  }
  return { id: base.id, name: base.name, type: base.type, maxHp: base.maxHp, hp: base.maxHp, speed: base.speed, fainted: false, moves: moves };
}

function otherSide(side) {
  if (side === "A") return "B";
  return "A";
}

function createBattle(mode, usernameA, teamA, usernameB, teamB) {
  const id = crypto.randomBytes(8).toString("hex");
  const teamListA = [];
  for (let i = 0; i < teamA.length; i++) { teamListA.push(makeBattlePokemon(teamA[i])); }
  const teamListB = [];
  for (let i = 0; i < teamB.length; i++) { teamListB.push(makeBattlePokemon(teamB[i])); }
  const battle = {
    id: id,
    mode: mode,
    players: {
      A: { username: usernameA, team: teamListA, active: 0, lastSeen: Date.now() },
      B: { username: usernameB, team: teamListB, active: 0, lastSeen: Date.now() },
    },
    turn: 1,
    phase: "choose", // "choose", "replace", "finished"
    actions: { A: null, B: null },
    needsReplacement: { A: false, B: false },
    events: [],
    status: "active", // "active", "finished", "disrupted", "cancelled"
    winner: null,
    rewarded: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  battles[id] = battle;
  activeBattle[usernameA] = id;
  if (mode === "pvp") activeBattle[usernameB] = id;
  pushEvent(battle, { kind: "sendout", side: "A", pokemonId: teamListA[0].id, text: usernameA + " sent out " + teamListA[0].name + "!" });
  pushEvent(battle, { kind: "sendout", side: "B", pokemonId: teamListB[0].id, text: usernameB + " sent out " + teamListB[0].name + "!" });
  return battle;
}

// Frees both accounts so they can start a new battle.
function releaseBattle(battle) {
  battle.updatedAt = Date.now();
  if (battle.mode === "pvp") {
    delete activeBattle[battle.players.A.username];
    delete activeBattle[battle.players.B.username];
  } else { delete activeBattle[battle.players.A.username]; }
}

// --- Team validation

// Checks a team array against the player's account. Returns an error message,
// or null when the team is valid.
function validateTeam(team) {
  if (!Array.isArray(team)) return "Team is not valid.";
  if (team.length < 1 || team.length > 3) return "A team must have between 1 and 3 Pokemon.";
  const seen = {};
  for (let i = 0; i < team.length; i++) {
    const id = team[i];
    if (seen[id]) return "The same Pokemon cannot appear twice in a team.";
    seen[id] = true;
  }
  return null;
}

// Full validation that also checks ownership and the starter rule.
function validateTeamForAccount(username, team) {
  const basicError = validateTeam(team);
  if (basicError) return basicError;
  const account = accounts[username];
  if (!account) return "Account not found.";
  for (let i = 0; i < team.length; i++) { if (account.ownedPokemon.indexOf(team[i]) === -1) return "You do not own that Pokemon."; }
  if (team.indexOf(account.starterPokemon) === -1) return "Your starter Pokemon must always be on your team.";
  return null;
}

// --- Battle actions

// Returns an error message, or null when the action is allowed.
function validateAction(battle, side, action) {
  if (!action || typeof action !== "object") return "Invalid action.";
  const player = battle.players[side];
  const active = player.team[player.active];
  if (action.type === "move") {
    const index = action.moveIndex;
    if (typeof index !== "number" || index < 0 || index >= active.moves.length) return "Invalid move.";
    if (active.moves[index].pp <= 0) return "That move has no PP left.";
    return null;
  }
  if (action.type === "struggle") {
    // Struggle is only allowed when every move is out of PP.
    let hasUsableMove = false;
    for (let i = 0; i < active.moves.length; i++) { if (active.moves[i].pp > 0) hasUsableMove = true; }
    if (hasUsableMove) return "You still have moves with PP left.";
    return null;
  }
  if (action.type === "switch") return validateSwitch(battle, side, action.index);
  if (action.type === "item") {
    const item = ITEM_BY_ID[action.item];
    if (!item) return "Invalid item.";
    const account = accounts[player.username];
    if (!account) return "You cannot use items here.";
    const owned = account.inventory[action.item] || 0;
    if (owned <= 0) return "You do not own that item.";
    if (item.heal && active.hp >= active.maxHp) return "Your Pokemon is already at full HP.";
    return null;
  }
  return "Invalid action.";
}

function validateSwitch(battle, side, index) {
  const player = battle.players[side];
  if (typeof index !== "number" || index < 0 || index >= player.team.length) return "Invalid Pokemon.";
  if (index === player.active) return "That Pokemon is already in battle.";
  if (player.team[index].fainted) return "That Pokemon has fainted.";
  return null;
}

// Applies a switch and writes a message into the battle log.
function applySwitch(battle, side, index) {
  const player = battle.players[side];
  const oldName = player.team[player.active].name;
  player.active = index;
  const newName = player.team[index].name;
  pushEvent(battle, {
    kind: "switch",
    side: side,
    toId: player.team[index].id,
    toName: newName,
    activeIndex: index,
    text: player.username + " withdrew " + oldName + ". Go " + newName + "!",
  });
}

function applyItem(battle, side, itemId) {
  const player = battle.players[side];
  const active = player.team[player.active];
  const item = ITEM_BY_ID[itemId];
  // Take the item out of the player's saved inventory straight away.
  const account = accounts[player.username];
  if (account && account.inventory[itemId] > 0) { account.inventory[itemId] = account.inventory[itemId] - 1; saveAccounts(); }
  if (item.heal) {
    active.hp = active.hp + item.heal;
    if (active.hp > active.maxHp) active.hp = active.maxHp;
  } else if (item.speedBoost) { active.speed = active.speed + item.speedBoost; }
  pushEvent(battle, {
    kind: "item",
    side: side,
    itemName: item.name,
    targetHp: active.hp,
    targetMaxHp: active.maxHp,
    text: player.username + " used a " + item.name + " on " + active.name + "!",
  });
}

// One Pokemon attacks the other. Damage = power x type multiplier.
function performMove(battle, side, action) {
  const attacker = battle.players[side].team[battle.players[side].active];
  const targetSide = otherSide(side);
  const defender = battle.players[targetSide].team[battle.players[targetSide].active];
  let move;
  if (action.type === "struggle") {
    move = { name: "Struggle", type: "Normal", power: 25 };
  } else { move = attacker.moves[action.moveIndex]; move.pp = move.pp - 1; }
  const multiplier = typeMultiplier(move.type, defender.type);
  let damage = Math.floor(move.power * multiplier);
  if (damage < 1) {
    damage = 1; // a damaging move always does at least 1 point
  }
  defender.hp = defender.hp - damage;
  if (defender.hp < 0) defender.hp = 0;
  let text = attacker.name + " used " + move.name + "!";
  if (multiplier > 1) {
    text = text + " It was super effective!";
  } else if (multiplier < 1) { text = text + " It was not very effective..."; }
  text = text + " " + defender.name + " took " + damage + " damage!";
  pushEvent(battle, {
    kind: "move",
    side: side,
    moveName: move.name,
    targetSide: targetSide,
    targetName: defender.name,
    damage: damage,
    effective: multiplier,
    targetHp: defender.hp,
    targetMaxHp: defender.maxHp,
    text: text,
  });
  if (defender.hp === 0) {
    defender.fainted = true;
    pushEvent(battle, { kind: "faint", side: targetSide, name: defender.name, text: defender.name + " fainted!" });
  }
}

// The computer just picks a random move it is still allowed to use.
function chooseComputerAction(battle, side) {
  const active = battle.players[side].team[battle.players[side].active];
  const usable = [];
  for (let i = 0; i < active.moves.length; i++) { if (active.moves[i].pp > 0) usable.push(i); }
  if (usable.length === 0) {
    return { type: "struggle" };
  }
  const pick = usable[Math.floor(Math.random() * usable.length)];
  return { type: "move", moveIndex: pick };
}

// Gives the computer a new Pokemon when its active one faints.
function doComputerReplacement(battle) {
  const player = battle.players.B;
  for (let i = 0; i < player.team.length; i++) {
    if (!player.team[i].fainted && i !== player.active) { applySwitch(battle, "B", i); battle.needsReplacement.B = false; return; }
  }
  battle.needsReplacement.B = false;
}

// --- Turn resolution

function resolveTurn(battle) {
  const actionA = battle.actions.A;
  const actionB = battle.actions.B;
  battle.actions.A = null;
  battle.actions.B = null;
  battle.turn = battle.turn + 1;
  // Step 1: switches first, then items. Player A is always handled first.
  if (actionA && actionA.type === "switch") applySwitch(battle, "A", actionA.index);
  if (actionB && actionB.type === "switch") applySwitch(battle, "B", actionB.index);
  if (actionA && actionA.type === "item") applyItem(battle, "A", actionA.item);
  if (actionB && actionB.type === "item") applyItem(battle, "B", actionB.item);
  // Step 2: attacks, faster Pokemon first. If both have the same Speed,
  // player A attacks first.
  function isAttack(action) {
    return action && (action.type === "move" || action.type === "struggle");
  }
  const order = [];
  if (isAttack(actionA)) order.push("A");
  if (isAttack(actionB)) order.push("B");
  order.sort(function (x, y) {
    const speedX = battle.players[x].team[battle.players[x].active].speed;
    const speedY = battle.players[y].team[battle.players[y].active].speed;
    if (speedX !== speedY) return speedY - speedX;
    if (x === "A") return -1;
    return 1;
  });
  for (let i = 0; i < order.length; i++) {
    const side = order[i];
    const attacker = battle.players[side].team[battle.players[side].active];
    if (attacker.fainted) {
      // A Pokemon that fainted before its turn cannot attack.
      pushEvent(battle, { kind: "message", text: attacker.name + " has already fainted and cannot attack." });
      continue;
    }
    const action = side === "A" ? actionA : actionB;
    performMove(battle, side, action);
  }
  // Step 3: deal with fainted Pokemon and check for a winner.
  checkAfterTurn(battle);
  battle.updatedAt = Date.now();
}

function checkAfterTurn(battle) {
  const A = battle.players.A;
  const B = battle.players.B;
  let aHasPokemon = false;
  for (let i = 0; i < A.team.length; i++) { if (!A.team[i].fainted) aHasPokemon = true; }
  let bHasPokemon = false;
  for (let i = 0; i < B.team.length; i++) { if (!B.team[i].fainted) bHasPokemon = true; }
  if (!aHasPokemon && !bHasPokemon) {
    finishBattle(battle, null); // draw
    return;
  }
  if (!aHasPokemon) { finishBattle(battle, "B"); return; }
  if (!bHasPokemon) { finishBattle(battle, "A"); return; }
  // Someone's active Pokemon fainted, so they must send out another one.
  if (A.team[A.active].fainted) battle.needsReplacement.A = true;
  if (B.team[B.active].fainted) battle.needsReplacement.B = true;
  if (battle.mode === "computer" && battle.needsReplacement.B) doComputerReplacement(battle);
  if (battle.needsReplacement.A || battle.needsReplacement.B) {
    battle.phase = "replace";
  } else { battle.phase = "choose"; }
}

// Ends the battle and hands out rewards. Rewards are only ever given once
// because of the battle.rewarded flag.
function finishBattle(battle, winnerSide) {
  if (battle.status !== "active") return;
  battle.status = "finished";
  battle.phase = "finished";
  battle.winner = winnerSide;
  if (winnerSide === null) {
    pushEvent(battle, { kind: "end", text: "Both teams fainted. The battle is a draw." });
  } else {
    const winnerName = battle.players[winnerSide].username;
    pushEvent(battle, { kind: "end", winnerSide: winnerSide, text: winnerName + " won the battle!" });
  }
  if (!battle.rewarded) {
    battle.rewarded = true;
    const winnerName = winnerSide ? battle.players[winnerSide].username : null;
    const loserName = winnerSide
      ? battle.players[otherSide(winnerSide)].username
      : null;
    if (winnerName && accounts[winnerName]) {
      accounts[winnerName].wins = accounts[winnerName].wins + 1;
      accounts[winnerName].currency = accounts[winnerName].currency + 100;
    }
    if (loserName && accounts[loserName]) accounts[loserName].losses = accounts[loserName].losses + 1;
    saveAccounts();
  }
  releaseBattle(battle);
}

// --- Sending battle state to the browser

function playerView(player) {
  const team = [];
  for (let i = 0; i < player.team.length; i++) {
    const pokemon = player.team[i];
    const moves = [];
    for (let m = 0; m < pokemon.moves.length; m++) {
      const move = pokemon.moves[m];
      moves.push({ name: move.name, type: move.type, power: move.power, pp: move.pp, maxPp: move.maxPp });
    }
    team.push({
      id: pokemon.id,
      name: pokemon.name,
      type: pokemon.type,
      maxHp: pokemon.maxHp,
      hp: pokemon.hp,
      speed: pokemon.speed,
      fainted: pokemon.fainted,
      moves: moves,
    });
  }
  return { username: player.username, active: player.active, team: team };
}

function battleView(battle, username) {
  let mySide = "A";
  if (battle.players.A.username !== username) mySide = "B";
  const opponentSide = otherSide(mySide);
  const account = accounts[username];
  const inventory = account ? account.inventory : {};
  return {
    id: battle.id,
    mode: battle.mode,
    status: battle.status,
    phase: battle.phase,
    turn: battle.turn,
    winner: battle.winner,
    mySide: mySide,
    me: playerView(battle.players[mySide]),
    opp: playerView(battle.players[opponentSide]),
    myActionSubmitted: battle.actions[mySide] !== null,
    inventory: inventory,
    events: battle.events,
  };
}

// --- Authentication routes

app.post("/api/register", function (req, res) {
  const username = String(req.body.username || "").trim();
  const password = String(req.body.password || "");
  const starter = String(req.body.starter || "");
  if (username === "") {
    return res.status(400).json({ error: "Please enter a username." });
  }
  if (username.length > 20) {
    return res.status(400).json({ error: "Username must be 20 characters or fewer." });
  }
  if (username.match(/^[A-Za-z0-9_]+$/) === null) {
    return res.status(400).json({ error: "Username may only contain letters, numbers and underscores." });
  }
  if (password === "") {
    return res.status(400).json({ error: "Please enter a password." });
  }
  if (STARTER_IDS.indexOf(starter) === -1) {
    return res.status(400).json({ error: "Please choose a starter Pokemon." });
  }
  // Reject a username that already exists, ignoring capital letters.
  const names = Object.keys(accounts);
  for (let i = 0; i < names.length; i++) {
    if (names[i].toLowerCase() === username.toLowerCase()) {
      return res.status(400).json({ error: "That username is already taken." });
    }
  }
  accounts[username] = {
    username: username,
    passwordHash: createPasswordRecord(password),
    starterPokemon: starter,
    ownedPokemon: [starter],
    team: [starter],
    wins: 0,
    losses: 0,
    currency: 0,
    inventory: { potion: 1, superpotion: 0, xspeed: 0 },
  };
  saveAccounts();
  const token = makeSessionFor(username);
  res.json({ token: token, account: publicAccount(username) });
});

app.post("/api/login", function (req, res) {
  const username = String(req.body.username || "").trim();
  const password = String(req.body.password || "");
  const account = accounts[username];
  if (!account) {
    return res.status(401).json({ error: "Incorrect username or password." });
  }
  if (!passwordMatches(password, account.passwordHash)) {
    return res.status(401).json({ error: "Incorrect username or password." });
  }
  const token = makeSessionFor(username);
  res.json({ token: token, account: publicAccount(username) });
});

app.post("/api/logout", requireLogin, function (req, res) {
  // Make sure everything is saved before the session ends.
  try {
    saveAccounts();
  } catch (error) {
    return res.status(500).json({ error: "Could not save your account. Please try again." });
  }
  const token = req.headers["x-session-token"];
  delete sessions[token];
  res.json({ ok: true });
});

app.get("/api/me", requireLogin, function (req, res) {
  res.json({ account: publicAccount(req.username) });
});

// --- Pokemon, store and account routes

app.get("/api/pokemon", function (req, res) {
  res.json({ pokemon: POKEMON });
});

app.get("/api/items", function (req, res) {
  res.json({ items: ITEMS });
});

app.get("/api/leaderboard", requireLogin, function (req, res) {
  const rows = [];
  const names = Object.keys(accounts);
  for (let i = 0; i < names.length; i++) {
    rows.push({ username: accounts[names[i]].username, wins: accounts[names[i]].wins, losses: accounts[names[i]].losses });
  }
  // Highest wins first. Ties are broken alphabetically by username.
  rows.sort(function (x, y) {
    if (y.wins !== x.wins) return y.wins - x.wins;
    return x.username.toLowerCase().localeCompare(y.username.toLowerCase());
  });
  let myRank = 0;
  for (let i = 0; i < rows.length; i++) { rows[i].rank = i + 1; if (rows[i].username === req.username) myRank = i + 1; }
  res.json({ rows: rows, myRank: myRank });
});

app.post("/api/team", requireLogin, function (req, res) {
  const team = req.body.team;
  const error = validateTeamForAccount(req.username, team);
  if (error) {
    return res.status(400).json({ error: error });
  }
  accounts[req.username].team = team;
  saveAccounts();
  res.json({ account: publicAccount(req.username) });
});

app.post("/api/store/buy", requireLogin, function (req, res) {
  const account = accounts[req.username];
  const itemId = String(req.body.itemId || "");
  // First check whether this is a consumable item.
  const item = ITEM_BY_ID[itemId];
  if (item) {
    if (account.currency < item.price) {
      return res.status(400).json({ error: "You do not have enough currency." });
    }
    account.currency = account.currency - item.price;
    account.inventory[itemId] = (account.inventory[itemId] || 0) + 1;
    saveAccounts();
    return res.json({ message: "You bought a " + item.name + "!", account: publicAccount(req.username) });
  }
  // Otherwise it should be a Pokemon.
  const pokemon = POKEMON_BY_ID[itemId];
  if (!pokemon) {
    return res.status(400).json({ error: "That item does not exist." });
  }
  if (pokemon.starter) {
    return res.status(400).json({ error: "Starter Pokemon are chosen at account creation." });
  }
  if (account.ownedPokemon.indexOf(itemId) !== -1) {
    return res.status(400).json({ error: "You already own that Pokemon." });
  }
  if (account.currency < pokemon.price) {
    return res.status(400).json({ error: "You do not have enough currency." });
  }
  account.currency = account.currency - pokemon.price;
  account.ownedPokemon.push(itemId);
  saveAccounts();
  res.json({ message: "You bought " + pokemon.name + "!", account: publicAccount(req.username) });
});

// --- Starting a battle against the computer

app.post("/api/battle/computer", requireLogin, function (req, res) {
  const username = req.username;
  // If a previous computer battle was left unfinished (for example the player
  // refreshed the page), cancel it. No win, loss or reward is given, and the
  // player can start a new battle straight away.
  const existingId = activeBattle[username];
  if (existingId) {
    const existing = battles[existingId];
    if (existing && existing.status === "active" && existing.mode === "computer") {
      existing.status = "cancelled";
      existing.phase = "finished";
      releaseBattle(existing);
    }
  }
  if (activeBattle[username]) {
    return res.status(400).json({ error: "You are already in a battle. Finish it or forfeit it first." });
  }
  const account = accounts[username];
  const teamError = validateTeamForAccount(username, account.team);
  if (teamError) {
    return res.status(400).json({ error: teamError });
  }
  // The computer gets a random team of one to three different Pokemon.
  const pool = [];
  for (let i = 0; i < POKEMON.length; i++) { pool.push(POKEMON[i].id); }
  const computerTeam = [];
  const teamSize = 1 + Math.floor(Math.random() * 3);
  while (computerTeam.length < teamSize) {
    const pick = Math.floor(Math.random() * pool.length);
    const id = pool[pick];
    if (computerTeam.indexOf(id) === -1) computerTeam.push(id);
  }
  const battle = createBattle("computer", username, account.team, "Computer", computerTeam);
  res.json({ battleId: battle.id });
});

// --- PvP rooms

const ROOM_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no confusing 0/O or 1/I

function makeRoomCode() {
  let code = "";
  for (let i = 0; i < 6; i++) { code = code + ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)]; }
  if (rooms[code]) return makeRoomCode();
  return code;
}

app.post("/api/rooms/create", requireLogin, function (req, res) {
  const username = req.username;
  if (activeBattle[username]) {
    return res.status(400).json({ error: "You are already in a battle." });
  }
  // If the player already had an open room (for example after reloading the
  // page) we close it first, so there is only ever one open room per account.
  if (hostRoom[username]) { delete rooms[hostRoom[username]]; delete hostRoom[username]; }
  const teamError = validateTeamForAccount(username, accounts[username].team);
  if (teamError) {
    return res.status(400).json({ error: teamError });
  }
  const code = makeRoomCode();
  rooms[code] = { code: code, host: username, guest: null, battleId: null, createdAt: Date.now() };
  hostRoom[username] = code;
  res.json({ code: code });
});

app.post("/api/rooms/join", requireLogin, function (req, res) {
  const username = req.username;
  const code = String(req.body.code || "").trim().toUpperCase();
  if (activeBattle[username]) {
    return res.status(400).json({ error: "You are already in a battle." });
  }
  const room = rooms[code];
  if (!room) {
    return res.status(404).json({ error: "That room code does not exist." });
  }
  if (room.guest) {
    return res.status(400).json({ error: "That room is already full." });
  }
  if (room.host === username) {
    return res.status(400).json({ error: "You cannot battle your own account." });
  }
  const teamError = validateTeamForAccount(username, accounts[username].team);
  if (teamError) {
    return res.status(400).json({ error: teamError });
  }
  const hostTeamError = validateTeamForAccount(room.host, accounts[room.host].team);
  if (hostTeamError) {
    delete rooms[code];
    delete hostRoom[room.host];
    return res.status(400).json({ error: "The host's team is not valid any more." });
  }
  room.guest = username;
  delete hostRoom[room.host];
  const battle = createBattle(
    "pvp",
    room.host,
    accounts[room.host].team,
    username,
    accounts[username].team
  );
  room.battleId = battle.id;
  res.json({ battleId: battle.id });
});

app.get("/api/rooms/:code", requireLogin, function (req, res) {
  const code = String(req.params.code || "").toUpperCase();
  const room = rooms[code];
  if (!room) {
    return res.status(404).json({ error: "That room no longer exists." });
  }
  res.json({ code: room.code, host: room.host, guest: room.guest, battleId: room.battleId });
});

app.post("/api/rooms/cancel", requireLogin, function (req, res) {
  const code = String(req.body.code || "").toUpperCase();
  const room = rooms[code];
  if (room && room.host === req.username && !room.battleId) { delete rooms[code]; delete hostRoom[req.username]; }
  res.json({ ok: true });
});

// --- Battle routes

// Reading the battle state also counts as a "heartbeat", which is how we know
// a player is still connected.
app.get("/api/battle/:id", requireLogin, function (req, res) {
  const battle = battles[req.params.id];
  if (!battle) {
    return res.status(404).json({ error: "That battle no longer exists." });
  }
  const side = findSide(battle, req.username);
  if (!side) {
    return res.status(403).json({ error: "You are not part of this battle." });
  }
  if (battle.status === "active") battle.players[side].lastSeen = Date.now();
  res.json({ battle: battleView(battle, req.username) });
});

function findSide(battle, username) {
  if (battle.players.A.username === username) return "A";
  if (battle.players.B.username === username) return "B";
  return null;
}

app.post("/api/battle/:id/action", requireLogin, function (req, res) {
  const battle = battles[req.params.id];
  if (!battle) {
    return res.status(404).json({ error: "That battle no longer exists." });
  }
  const side = findSide(battle, req.username);
  if (!side) {
    return res.status(403).json({ error: "You are not part of this battle." });
  }
  if (battle.status !== "active") {
    return res.status(400).json({ error: "This battle is not active." });
  }
  battle.players[side].lastSeen = Date.now();
  const action = req.body.action;
  // Replacing a fainted Pokemon does not use up a normal turn.
  if (battle.phase === "replace") {
    if (!battle.needsReplacement[side]) {
      return res.status(400).json({ error: "You do not need to switch Pokemon." });
    }
    if (!action || action.type !== "switch") {
      return res.status(400).json({ error: "Choose a Pokemon to send out." });
    }
    const switchError = validateSwitch(battle, side, action.index);
    if (switchError) {
      return res.status(400).json({ error: switchError });
    }
    applySwitch(battle, side, action.index);
    battle.needsReplacement[side] = false;
    if (!battle.needsReplacement.A && !battle.needsReplacement.B) battle.phase = "choose";
    return res.json({ ok: true });
  }
  if (battle.actions[side] !== null) {
    return res.status(400).json({ error: "You already chose an action for this turn." });
  }
  if (req.body.turn !== battle.turn) {
    return res.status(400).json({ error: "That turn is out of date. Please try again." });
  }
  const actionError = validateAction(battle, side, action);
  if (actionError) {
    return res.status(400).json({ error: actionError });
  }
  battle.actions[side] = action;
  // In a computer battle the computer decides right after the player does.
  if (battle.mode === "computer" && battle.actions.B === null) battle.actions.B = chooseComputerAction(battle, "B");
  if (battle.actions.A !== null && battle.actions.B !== null) resolveTurn(battle);
  res.json({ ok: true });
});

// An explicit forfeit. This is only ever sent when the player clicked
// Forfeit / Main Menu / Logout on purpose, so it is different from a
// connection timeout below.
app.post("/api/battle/:id/forfeit", requireLogin, function (req, res) {
  const battle = battles[req.params.id];
  if (!battle) {
    return res.status(404).json({ error: "That battle no longer exists." });
  }
  const side = findSide(battle, req.username);
  if (!side) {
    return res.status(403).json({ error: "You are not part of this battle." });
  }
  if (battle.status !== "active") {
    return res.json({ ok: true });
  }
  if (battle.mode === "computer") {
    // Leaving an unfinished computer battle just cancels it.
    battle.status = "cancelled";
    battle.phase = "finished";
    releaseBattle(battle);
    return res.json({ ok: true });
  }
  // A real PvP forfeit: the other player wins.
  finishBattle(battle, otherSide(side));
  res.json({ ok: true });
});

// --- Connection checks, room and battle cleanup

// How long a PvP player can go without talking to the server before we treat
// it as a lost connection (milliseconds).
const DISCONNECT_TIMEOUT = 18000;

function checkDisconnections() {
  const now = Date.now();
  const ids = Object.keys(battles);
  for (let i = 0; i < ids.length; i++) {
    const battle = battles[ids[i]];
    if (battle.status !== "active") continue;
    if (battle.mode === "computer") {
      // If the player closed the page or refreshed during a computer battle,
      // nobody is polling any more. Cancel it quietly so the account is free
      // to start a new battle. No win, loss or reward is given.
      if (now - battle.players.A.lastSeen > 30000) { battle.status = "cancelled"; battle.phase = "finished"; releaseBattle(battle); }
      continue;
    }
    const aLost = now - battle.players.A.lastSeen > DISCONNECT_TIMEOUT;
    const bLost = now - battle.players.B.lastSeen > DISCONNECT_TIMEOUT;
    if (aLost || bLost) {
      // A dropped connection is not a forfeit: no win, no loss, no currency.
      battle.status = "disrupted";
      battle.phase = "finished";
      pushEvent(battle, { kind: "end", text: "The battle was interrupted because a player lost their connection." });
      releaseBattle(battle);
      battle.updatedAt = Date.now();
    }
  }
}

function cleanupOldThings() {
  const now = Date.now();
  const codes = Object.keys(rooms);
  for (let i = 0; i < codes.length; i++) {
    const room = rooms[codes[i]];
    if (!room.battleId && now - room.createdAt > 10 * 60 * 1000) { delete hostRoom[room.host]; delete rooms[codes[i]]; }
  }
  const ids = Object.keys(battles);
  for (let i = 0; i < ids.length; i++) {
    const battle = battles[ids[i]];
    if (battle.status !== "active" && now - battle.updatedAt > 5 * 60 * 1000) delete battles[ids[i]];
  }
}

setInterval(function () {
  checkDisconnections();
  cleanupOldThings();
}, 2000);

// ---------------------------------------------------------------------------

app.listen(PORT, function () {
  console.log("Listening on port " + PORT + "...");
});
