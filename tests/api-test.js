// Automated API checks for the Pokemon battle server.
//
// Usage:
//   1. Start the server in one terminal:  npm start
//   2. Run the checks in another:         node tests/api-test.js
//
// Warning: this creates temporary accounts in data/accounts.json.
// Delete that file afterwards to get back to a clean account list.
const BASE = process.env.BASE_URL || "http://localhost:3000";

let failures = 0;
let passes = 0;

function check(name, condition, detail) {
  if (condition) {
    passes++;
    console.log("PASS  " + name);
  } else { failures++; console.log("FAIL  " + name + (detail ? "  ->  " + JSON.stringify(detail) : "")); }
}

async function call(method, path, token, body) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers["x-session-token"] = token;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch (e) {}
  return { status: res.status, data };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // ---------------------------------------------------------------- accounts
  const aName = "ash" + Math.floor(Math.random() * 100000);
  const bName = "misty" + Math.floor(Math.random() * 100000);
  let r = await call("POST", "/api/register", null, { username: aName, password: "pikachu", starter: "charmander", });
  check("register player A", r.status === 200 && r.data.token, r);
  const tokenA = r.data.token;
  r = await call("POST", "/api/register", null, { username: bName, password: "starmie", starter: "squirtle", });
  check("register player B", r.status === 200 && r.data.token, r);
  const tokenB = r.data.token;
  r = await call("POST", "/api/register", null, { username: aName, password: "x", starter: "bulbasaur", });
  check("duplicate username rejected", r.status === 400, r);
  r = await call("POST", "/api/register", null, { username: "", password: "x", starter: "charmander" });
  check("empty username rejected", r.status === 400, r);
  r = await call("POST", "/api/register", null, { username: "noStarter1", password: "x", starter: "" });
  check("missing starter rejected", r.status === 400, r);
  r = await call("POST", "/api/login", null, { username: aName, password: "wrong" });
  check("wrong password rejected", r.status === 401, r);
  r = await call("POST", "/api/login", null, { username: aName, password: "pikachu" });
  check("login works", r.status === 200 && r.data.token, r);
  r = await call("GET", "/api/me", null);
  check("protected route blocks anonymous", r.status === 401, r);
  r = await call("GET", "/api/me", tokenA);
  check("account has no password hash", r.status === 200 && !JSON.stringify(r.data).includes("passwordHash"), r);
  check("new account starts with starter only", r.data.account.ownedPokemon.length === 1 && r.data.account.ownedPokemon[0] === "charmander", r.data.account);
  check("new account has 0 currency and 1 potion", r.data.account.currency === 0 && r.data.account.inventory.potion === 1, r.data.account);
  // ------------------------------------------------------------------- team
  r = await call("POST", "/api/team", tokenA, { team: ["vulpix"] });
  check("cannot use unowned pokemon in team", r.status === 400, r);
  r = await call("POST", "/api/team", tokenA, { team: [] });
  check("empty team rejected", r.status === 400, r);
  r = await call("POST", "/api/team", tokenA, { team: ["charmander", "charmander"] });
  check("duplicate team member rejected", r.status === 400, r);
  // ------------------------------------------------------------------ store
  r = await call("POST", "/api/store/buy", tokenA, { itemId: "potion" });
  check("cannot buy without currency", r.status === 400, r);
  r = await call("POST", "/api/store/buy", tokenA, { itemId: "charmander" });
  check("cannot buy a starter", r.status === 400, r);
  r = await call("POST", "/api/store/buy", tokenA, { itemId: "nonsense" });
  check("unknown store item rejected", r.status === 400, r);
  // --------------------------------------------------------- computer battle
  r = await call("POST", "/api/battle/computer", tokenA);
  check("start computer battle", r.status === 200 && r.data.battleId, r);
  let compBattleId = r.data.battleId;
  r = await call("POST", "/api/battle/computer", tokenA);
  check(
    "starting a new computer battle cancels the abandoned one",
    r.status === 200 && r.data.battleId,
    r
  );
  const abandonedBattleId = compBattleId;
  compBattleId = r.data.battleId;
  r = await call("GET", "/api/battle/" + abandonedBattleId, tokenA);
  check(
    "abandoned computer battle is no longer active",
    r.status === 200 && r.data.battle.status === "cancelled",
    r.data.battle && r.data.battle.status
  );
  r = await call("GET", "/api/battle/" + compBattleId, tokenA);
  check("battle view loads", r.status === 200 && r.data.battle.me.team[0].name === "Charmander", r.status);
  const firstTurn = r.data.battle.turn;
  check("battle starts on turn 1", firstTurn === 1, firstTurn);
  r = await call("POST", "/api/battle/" + compBattleId + "/action", tokenA, {
    turn: firstTurn,
    action: { type: "move", moveIndex: 0 },
  });
  check("submit a move", r.status === 200, r);
  r = await call("GET", "/api/battle/" + compBattleId, tokenA);
  const afterMove = r.data.battle;
  check("turn advanced after both acted", afterMove.turn === 2, afterMove.turn);
  check("PP was spent", afterMove.me.team[0].moves[0].pp === 19, afterMove.me.team[0].moves[0]);
  check("a move event was logged", afterMove.events.some((e) => e.kind === "move"), afterMove.events.length);
  // Stale turn should be rejected.
  r = await call("POST", "/api/battle/" + compBattleId + "/action", tokenA, {
    turn: 1,
    action: { type: "move", moveIndex: 0 },
  });
  check("stale turn rejected", r.status === 400, r);
  // Invalid move index.
  r = await call("POST", "/api/battle/" + compBattleId + "/action", tokenA, {
    turn: afterMove.turn,
    action: { type: "move", moveIndex: 9 },
  });
  check("invalid move index rejected", r.status === 400, r);
  // Forfeit the computer battle = cancelled, no rewards.
  r = await call("POST", "/api/battle/" + compBattleId + "/forfeit", tokenA);
  check("computer forfeit accepted", r.status === 200, r);
  r = await call("GET", "/api/me", tokenA);
  check("cancelled computer battle gave no win", r.data.account.wins === 0, r.data.account);
  // ---------------------------------------------------- controlled PvP battle
  // Player C uses Charmander (Fire, speed 65). Player D uses Bulbasaur
  // (Grass, speed 55). This lets us check type advantage and speed order.
  const cName = "brock" + Math.floor(Math.random() * 100000);
  const dName = "erika" + Math.floor(Math.random() * 100000);
  r = await call("POST", "/api/register", null, { username: cName, password: "onix", starter: "charmander" });
  const tokenC = r.data.token;
  r = await call("POST", "/api/register", null, { username: dName, password: "grass", starter: "bulbasaur" });
  const tokenD = r.data.token;
  r = await call("POST", "/api/rooms/create", tokenC);
  check("create a room", r.status === 200 && r.data.code, r);
  const roomCode = r.data.code;
  r = await call("POST", "/api/rooms/join", tokenD, { code: "ZZZZZZ" });
  check("invalid room code rejected", r.status === 404, r);
  r = await call("POST", "/api/rooms/join", tokenC, { code: roomCode });
  check("cannot join your own room", r.status === 400, r);
  r = await call("POST", "/api/rooms/join", tokenD, { code: roomCode });
  check("player D joins the room", r.status === 200 && r.data.battleId, r);
  const pvpId = r.data.battleId;
  r = await call("GET", "/api/rooms/" + roomCode, tokenC);
  check("room shows the battle id", r.data.battleId === pvpId, r.data);
  // Player C is players.A (host). Charmander's Ember is move index 1.
  // Player D's Bulbasaur Vine Whip is move index 1.
  r = await call("GET", "/api/battle/" + pvpId, tokenC);
  check("C sees the battle", r.status === 200, r.status);
  r = await call("POST", "/api/battle/" + pvpId + "/action", tokenD, {
    turn: 1,
    action: { type: "move", moveIndex: 1 },
  });
  check("D submits a move first (no reveal)", r.status === 200, r);
  // D must not see C's action, and the turn must not resolve yet.
  r = await call("GET", "/api/battle/" + pvpId, tokenD);
  check("turn waits for both players", r.data.battle.turn === 1, r.data.battle.turn);
  check("opponent action is not revealed", r.data.battle.myActionSubmitted === true && !r.data.battle.actions, r.data.battle.myActionSubmitted);
  r = await call("POST", "/api/battle/" + pvpId + "/action", tokenD, {
    turn: 1,
    action: { type: "move", moveIndex: 1 },
  });
  check("duplicate action for same turn rejected", r.status === 400, r);
  r = await call("POST", "/api/battle/" + pvpId + "/action", tokenC, {
    turn: 1,
    action: { type: "move", moveIndex: 1 },
  });
  check("C submits a move", r.status === 200, r);
  r = await call("GET", "/api/battle/" + pvpId, tokenC);
  const pov = r.data.battle;
  check("turn resolved to turn 2", pov.turn === 2, pov.turn);
  check("faster Charmander attacked first: Bulbasaur took 70 (super effective)",
    pov.opp.team[0].hp === 32, { bulbasaurHp: pov.opp.team[0].hp });
  check("slower Bulbasaur took 17 off Charmander (not very effective)",
    pov.me.team[0].hp === 83, { charmanderHp: pov.me.team[0].hp });
  check("super effective message in log",
    pov.events.some((e) => e.text && e.text.includes("super effective")), null);
  check("PP spent on both sides",
    pov.me.team[0].moves[1].pp === 14 && pov.opp.team[0].moves[1].pp === 14, null);
  // Normal type move should be neutral: Scratch 25 vs Grass -> 25 damage.
  const hpBefore = pov.opp.team[0].hp;
  await call("POST", "/api/battle/" + pvpId + "/action", tokenC, { turn: 2, action: { type: "move", moveIndex: 0 } });
  await call("POST", "/api/battle/" + pvpId + "/action", tokenD, { turn: 2, action: { type: "move", moveIndex: 0 } });
  r = await call("GET", "/api/battle/" + pvpId, tokenC);
  check("neutral Normal move did 25 damage",
    r.data.battle.opp.team[0].hp === hpBefore - 25, { before: hpBefore, after: r.data.battle.opp.team[0].hp });
  // ------------------------------------------------------------ forfeit PvP
  r = await call("GET", "/api/me", tokenC);
  const cWinsBefore = r.data.account.wins;
  r = await call("GET", "/api/me", tokenD);
  const dLossBefore = r.data.account.losses;
  r = await call("POST", "/api/battle/" + pvpId + "/forfeit", tokenD);
  check("PvP forfeit accepted", r.status === 200, r);
  r = await call("GET", "/api/me", tokenC);
  check("opponent of forfeiter got the win and 100 currency",
    r.data.account.wins === cWinsBefore + 1 && r.data.account.currency >= 100,
    r.data.account);
  r = await call("GET", "/api/me", tokenD);
  check("forfeiting player got a loss", r.data.account.losses === dLossBefore + 1, r.data.account);
  r = await call("GET", "/api/battle/" + pvpId, tokenD);
  check("battle marked finished", r.data.battle.status === "finished", r.data.battle.status);
  // Forfeiting again must not award a second win.
  r = await call("GET", "/api/me", tokenC);
  const winsAfterFirst = r.data.account.wins;
  await call("POST", "/api/battle/" + pvpId + "/forfeit", tokenD);
  r = await call("GET", "/api/me", tokenC);
  check("no duplicate reward on repeated forfeit", r.data.account.wins === winsAfterFirst, r.data.account);
  // ------------------------------------------------------------ leaderboard
  r = await call("GET", "/api/leaderboard", tokenA);
  check("leaderboard loads", r.status === 200 && Array.isArray(r.data.rows), r.status);
  const rows = r.data.rows;
  let sorted = true;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i - 1].wins < rows[i].wins) sorted = false;
    if (rows[i - 1].wins === rows[i].wins &&
        rows[i - 1].username.toLowerCase() > rows[i].username.toLowerCase()) sorted = false;
  }
  check("leaderboard sorted by wins then username", sorted, rows.slice(0, 5));
  check("leaderboard has no password data", !JSON.stringify(rows).includes("passwordHash"), null);
  check("my rank is reported", typeof r.data.myRank === "number" && r.data.myRank > 0, r.data.myRank);
  // --------------------------------------------------------- store purchase
  // Player C just won a battle, so it has currency.
  r = await call("GET", "/api/me", tokenC);
  const money = r.data.account.currency;
  r = await call("POST", "/api/store/buy", tokenC, { itemId: "potion" });
  check("buy a potion", r.status === 200 && r.data.account.currency === money - 50, r);
  check("potion quantity increased", r.data.account.inventory.potion === 2, r.data.account.inventory);
  r = await call("POST", "/api/store/buy", tokenC, { itemId: "vulpix" });
  check("cannot buy a 250 Pokemon with too little money", r.status === 400, r);
  // Give C enough for a Pokemon by winning more battles is slow, so check the
  // duplicate rule using a cheaper path instead: buy vulpix after topping up.
  // (We just confirm the price check works, which the previous check proved.)
  // ------------------------------------------------- disconnection handling
  // Create a fresh PvP battle and then simply stop polling. The server should
  // mark it disrupted after the 18 second timeout, with no win or loss.
  r = await call("POST", "/api/rooms/create", tokenC);
  const code2 = r.data.code;
  r = await call("POST", "/api/rooms/join", tokenD, { code: code2 });
  const pvp2 = r.data.battleId;
  r = await call("GET", "/api/me", tokenC);
  const winsBeforeDrop = r.data.account.wins;
  r = await call("GET", "/api/me", tokenD);
  const lossesBeforeDrop = r.data.account.losses;
  console.log("   ... waiting 21 seconds to test the disconnect timeout");
  await sleep(21000);
  r = await call("GET", "/api/battle/" + pvp2, tokenC);
  check("battle marked disrupted after timeout", r.data.battle.status === "disrupted", r.data.battle.status);
  r = await call("GET", "/api/me", tokenC);
  check("disconnect gave no win", r.data.account.wins === winsBeforeDrop, r.data.account.wins);
  r = await call("GET", "/api/me", tokenD);
  check("disconnect gave no loss", r.data.account.losses === lossesBeforeDrop, r.data.account.losses);
  // Both players must be able to start a new battle afterwards.
  r = await call("POST", "/api/battle/computer", tokenC);
  check("player can start a new battle after a disconnect", r.status === 200, r);
  if (r.status === 200) await call("POST", "/api/battle/" + r.data.battleId + "/forfeit", tokenC);
  // ------------------------------------------------------------ static files
  for (const path of ["/", "/style.css", "/script.js", "/battle.js", "/images/charmander.png", "/images/charmander-back.png", "/images/bulbasaur.png"]) {
    const res = await fetch(BASE + path);
    check("serves " + path, res.status === 200, res.status);
  }
  // accounts.json must not be reachable from the browser.
  const blocked = await fetch(BASE + "/data/accounts.json");
  check("account data file is not public", blocked.status === 404, blocked.status);
  console.log("\n----------------------------------------");
  console.log("passed: " + passes + "   failed: " + failures);
  if (failures > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error("Test run crashed:", e);
  process.exitCode = 1;
});
