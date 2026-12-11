// SurwayPlan accounts and subscriptions, TEST MODE.
//
// Everything here is kept in this browser's own storage: no server, no email, no real payments.
// The pages only talk to the SurwayAccount object below, so going live means replacing the
// inside of these functions with calls to a login service and a payment provider. The pages
// themselves do not change.
(function () {
  const KEY = "surwayplan.accounts", SESSION = "surwayplan.session";
  const DAY = 86400000;

  // Prices in pounds and the number of properties ("listings") each plan covers in a month.
  // Change them here and every page follows. A year costs ten months.
  const PLANS = {
    free: { name: "Free", group: "free", listings: 1, people: 1, month: 0, year: 0 },
    pro: { name: "Pro 5", group: "pro", listings: 5, people: 1, month: 19, year: 190 },
    pro10: { name: "Pro 10", group: "pro", listings: 10, people: 1, month: 38, year: 380 },
    team: { name: "Team 20", group: "team", listings: 20, people: 5, month: 65, year: 650 },
    team40: { name: "Team 40", group: "team", listings: 40, people: 5, month: 100, year: 1000 },
    team60: { name: "Team 60", group: "team", listings: 60, people: 10, month: 150, year: 1500 },
    team100: { name: "Team 100", group: "team", listings: 100, people: 10, month: 240, year: 2400 }
  };
  const GUEST = "surwayplan.guest";
  const TRIAL_DAYS = 14;
  // The only card numbers test mode takes. Anything else is refused and nothing typed is kept.
  const TEST_CARDS = { "4242424242424242": "ok", "4000000000000002": "declined" };

  const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e) { return {}; } };
  const write = (all) => localStorage.setItem(KEY, JSON.stringify(all));
  const clean = (email) => String(email || "").trim().toLowerCase();
  const fail = (text) => { throw new Error(text); };

  async function digest(salt, password) {
    const bytes = new TextEncoder().encode(salt + ":" + password);
    const out = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [...out].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const newSalt = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");

  function checkPassword(password) {
    if (String(password || "").length < 8) fail("Use a password of at least 8 characters.");
  }

  function addPeriod(time, period) {
    const d = new Date(time);
    if (period === "year") d.setFullYear(d.getFullYear() + 1); else d.setMonth(d.getMonth() + 1);
    return d.getTime();
  }

  function payment(user, plan, period, last4) {
    const item = {
      id: "TEST-" + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 1296).toString(36).toUpperCase().padStart(2, "0"),
      date: Date.now(), plan, period, amount: PLANS[plan][period], last4
    };
    user.payments = [item, ...(user.payments || [])];
    return item;
  }

  // Brings a subscription up to date: renewals that fell due are charged, a cancelled plan ends.
  function settle(user) {
    const sub = user.sub;
    if (!sub) return false;
    let changed = false;
    while (sub && Date.now() >= sub.renews) {
      if (sub.cancelled) { delete user.sub; changed = true; break; }
      payment(user, sub.plan, sub.period, sub.last4);
      sub.renews = addPeriod(sub.renews, sub.period);
      changed = true;
    }
    return changed;
  }

  function current() {
    const email = localStorage.getItem(SESSION);
    if (!email) return null;
    const all = read(), user = all[email];
    if (!user) { localStorage.removeItem(SESSION); return null; }
    if (settle(user)) write(all);
    return user;
  }

  // What the person can use right now, in words the pages can show.
  function standing(user = current()) {
    if (!user) return { plan: "free", name: "Free", paid: false, trial: false, signedIn: false };
    if (user.sub) {
      const p = PLANS[user.sub.plan];
      return { plan: user.sub.plan, name: p.name, paid: true, trial: false, signedIn: true, period: user.sub.period,
               price: p[user.sub.period], renews: user.sub.renews, cancelled: !!user.sub.cancelled, last4: user.sub.last4 };
    }
    if (user.trialEnds > Date.now()) {
      return { plan: "pro", name: "Pro trial", paid: false, trial: true, signedIn: true,
               daysLeft: Math.ceil((user.trialEnds - Date.now()) / DAY), trialEnds: user.trialEnds };
    }
    return { plan: "free", name: "Free", paid: false, trial: false, signedIn: true, trialOver: true };
  }

  // ---------- Properties used this month ----------
  // A property counts the first time something is downloaded for it; after that every download
  // for the same property is free. The count starts again each month: on the day of the month a
  // paid plan began, or on the 1st for the free plan and the trial.
  function monthStart(user) {
    if (user && user.sub) {
      let t = user.sub.started, next;
      while ((next = addPeriod(t, "month")) <= Date.now()) t = next;
      return t;
    }
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  }
  function usageOf(user) {
    let u;
    if (user) u = user.usage;
    else { try { u = JSON.parse(localStorage.getItem(GUEST) || "null"); } catch (e) { u = null; } }
    const from = monthStart(user);
    return u && u.from === from ? u : { from, items: {} };
  }
  function allowance(user = current()) {
    const s = standing(user), u = usageOf(user), limit = PLANS[s.plan].listings, used = Object.keys(u.items).length;
    return { limit, used, left: Math.max(0, limit - used), resets: addPeriod(u.from, "month"), plan: s.plan,
             items: Object.values(u.items).sort((a, b) => b.time - a.time) };
  }

  function change(edit) {
    const email = localStorage.getItem(SESSION), all = read(), user = all[email];
    if (!user) fail("Please log in again.");
    const result = edit(user, all, email);
    write(all);
    return result;
  }

  const api = {
    PLANS, TRIAL_DAYS, testMode: true,
    current, standing,

    async signUp({ name, company, email, password }) {
      email = clean(email);
      if (!String(name || "").trim()) fail("Enter your name.");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail("Enter a valid email address.");
      checkPassword(password);
      const all = read();
      if (all[email]) fail("There is already an account with that email. Log in instead.");
      const salt = newSalt();
      all[email] = { email, name: name.trim(), company: String(company || "").trim(), salt, hash: await digest(salt, password),
                     created: Date.now(), trialEnds: Date.now() + TRIAL_DAYS * DAY, payments: [] };
      write(all);
      localStorage.setItem(SESSION, email);
      return all[email];
    },

    async logIn(email, password) {
      email = clean(email);
      const user = read()[email];
      if (!user || (await digest(user.salt, password)) !== user.hash) fail("That email and password do not match an account in this browser.");
      localStorage.setItem(SESSION, email);
      return user;
    },

    logOut() { localStorage.removeItem(SESSION); },

    // Test mode has no email, so a forgotten password is simply replaced.
    async resetPassword(email, password) {
      email = clean(email);
      checkPassword(password);
      const all = read(), user = all[email];
      if (!user) fail("There is no account with that email in this browser.");
      user.salt = newSalt();
      user.hash = await digest(user.salt, password);
      write(all);
    },

    async changePassword(oldPassword, password) {
      const user = current();
      if (!user) fail("Please log in again.");
      if ((await digest(user.salt, oldPassword)) !== user.hash) fail("Your current password is not right.");
      checkPassword(password);
      const salt = newSalt(), hash = await digest(salt, password);
      change((u) => { u.salt = salt; u.hash = hash; });
    },

    updateProfile({ name, company }) {
      if (!String(name || "").trim()) fail("Enter your name.");
      change((u) => { u.name = name.trim(); u.company = String(company || "").trim(); });
    },

    // Takes a payment and starts or changes the plan. Only the last four digits are kept.
    async subscribe(plan, period, card) {
      if (!PLANS[plan] || plan === "free" || !["month", "year"].includes(period)) fail("Choose a plan first.");
      const number = String(card?.number || "").replace(/\D/g, "");
      if (!String(card?.name || "").trim()) fail("Enter the name on the card.");
      if (!TEST_CARDS[number]) fail("Test mode only takes the test card 4242 4242 4242 4242. Do not enter a real card.");
      const m = /^(\d{1,2})\s*\/\s*(\d{2})$/.exec(String(card.expiry || "").trim());
      if (!m || +m[1] < 1 || +m[1] > 12) fail("Enter the expiry date as MM/YY.");
      if (new Date(2000 + +m[2], +m[1], 1).getTime() <= Date.now()) fail("That card has expired.");
      if (!/^\d{3,4}$/.test(String(card.cvc || "").trim())) fail("Enter the 3-digit security code.");
      await new Promise((r) => setTimeout(r, 900));
      if (TEST_CARDS[number] === "declined") fail("The card was declined. No payment was taken.");
      return change((u) => {
        const paid = payment(u, plan, period, number.slice(-4));
        u.sub = { plan, period, started: Date.now(), renews: addPeriod(Date.now(), period), last4: number.slice(-4) };
        u.trialEnds = 0;
        return paid;
      });
    },

    cancel() { change((u) => { if (u.sub) u.sub.cancelled = true; }); },
    resume() { change((u) => { if (u.sub) delete u.sub.cancelled; }); },

    async deleteAccount(password) {
      const user = current();
      if (!user) fail("Please log in again.");
      if ((await digest(user.salt, password)) !== user.hash) fail("Your password is not right.");
      change((u, all, email) => { delete all[email]; });
      localStorage.removeItem(SESSION);
    },

    allowance,
    // Downloads are allowed for a property already counted this month, or while the plan has
    // properties left. The built-in samples never count.
    can(what, key) {
      if (what !== "export" || !key) return true;
      const a = allowance(), u = usageOf(current());
      return !!u.items[key] || a.left > 0;
    },
    // Counts a property against this month. Returns false when the plan has none left.
    useListing(key, title) {
      if (!key) return true;
      const user = current(), u = usageOf(user);
      if (!u.items[key]) {
        if (allowance(user).left <= 0) return false;
        u.items[key] = { title: String(title || "Scan").slice(0, 80), time: Date.now() };
        if (user) change((x) => { x.usage = u; }); else localStorage.setItem(GUEST, JSON.stringify(u));
      }
      return true;
    },

    money(pounds) { return "£" + (Number.isInteger(pounds) ? pounds : pounds.toFixed(2)); },
    date(time) { return new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }); }
  };

  window.SurwayAccount = api;

  // ---------- Shared page furniture: the account links in the menu and the test-mode notice ----------
  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
  api.esc = esc;

  document.addEventListener("DOMContentLoaded", () => {
    const user = current();
    document.querySelectorAll("[data-account-links]").forEach((slot) => {
      slot.innerHTML = user
        ? '<a class="keep" href="account.html">' + esc(user.name.split(" ")[0]) + "’s account</a>"
        : '<a class="keep" href="login.html">Log in</a><a class="btn small" href="signup.html">Start free trial</a>';
    });
    if (document.body.hasAttribute("data-test-notice")) {
      const bar = document.createElement("div");
      bar.className = "testbar";
      bar.textContent = "Test mode: accounts are saved in this browser only and no real payment is taken.";
      document.body.prepend(bar);
    }
  });
})();
