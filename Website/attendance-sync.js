(() => {
  const empty = () => ({ subjects: {}, defaultTarget: 75 });
  const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const same = (a, b) => {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, i) => same(value, b[i]));
    if (!record(a) || !record(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
  };

  function reconcile(base, local, remote, preference, conflicts, path = []) {
    if (same(local, remote) || same(remote, base)) return local;
    if (same(local, base)) return remote;
    if (path.at(-1) === "days" && Array.isArray(local) && Array.isArray(remote)) {
      return Array.from({ length: 7 }, (_, day) => day).filter(day => {
        const wasScheduled = Array.isArray(base) && base.includes(day);
        const locallyScheduled = local.includes(day);
        return locallyScheduled === wasScheduled ? remote.includes(day) : locallyScheduled;
      });
    }
    if (record(local) && record(remote) && (base === undefined || record(base))) {
      return Object.fromEntries(Array.from(new Set([...Object.keys(local), ...Object.keys(remote)]))
        .map(key => [key, reconcile(base?.[key], local[key], remote[key], preference, conflicts, [...path, key])])
        .filter(([, value]) => value !== undefined));
    }
    conflicts.push(path);
    return preference === "cloud" ? remote : local;
  }

  async function getSnapshot({ client, user }) {
    const { data, error } = await client.from("attendance_sync")
      .select("revision,payload").eq("user_id", user.id).maybeSingle();
    if (error) throw error;
    return data || { revision: 0, payload: empty() };
  }

  async function writeSnapshot({ client, user }, revision, payload) {
    const table = client.from("attendance_sync");
    const row = { revision: revision + 1, payload };
    const request = revision
      ? table.update(row).eq("user_id", user.id).eq("revision", revision)
      : table.insert({ ...row, user_id: user.id });
    const { data, error } = await request.select("revision").maybeSingle();
    if (error && (revision || error.code !== "23505")) throw error;
    return Boolean(data);
  }

  window.createAttendanceSync = ({ read, apply, switchUser, readGuest, importGuestFiles, onStatus, storage }) => {
    let active = null;
    let timer;

    function report(context, status, conflicts = []) {
      if (active === context) onStatus(status, context?.user || null, conflicts);
    }

    function persist(context) {
      storage.set(context.key, { base: context.base, guestDecision: context.guestDecision });
    }

    function schedule(delay = 500) {
      clearTimeout(timer);
      if (active) timer = setTimeout(() => sync(), delay);
    }

    function setUser(client, user) {
      if (active?.user.id === user?.id) {
        if (active) active.user = user;
        else report(null, "off");
        return;
      }
      clearTimeout(timer);
      active = null;
      switchUser(user);
      if (user) {
        const key = "donut-attendance-sync:" + user.id;
        const cached = storage.get(key);
        active = { client, user, key, base: cached?.base || empty(), guestDecision: cached?.guestDecision, busy: false };
        schedule(0);
      }
      report(active, active ? "pending" : "off");
    }

    async function sync(preference) {
      const context = active;
      if (!context || context.busy) return;
      if (navigator.onLine === false) {
        report(context, "offline");
        return;
      }
      if (context.conflicts && !preference) return;
      context.busy = true;
      report(context, "syncing");
      try {
        for (let attempt = 0; attempt < 4; attempt++) {
          const remote = await getSnapshot(context);
          if (active !== context) return;
          const guest = context.guestDecision ? null : readGuest();
          if (guest && Object.keys(guest.subjects).length) {
            context.guestRemote = remote.payload;
            report(context, "import");
            return;
          }
          const conflicts = [];
          const local = read();
          const merged = reconcile(context.base, local, remote.payload, preference, conflicts);
          if (conflicts.length && !preference) {
            context.conflicts = true;
            report(context, "conflict", conflicts);
            return;
          }
          context.conflicts = false;
          if (!same(local, merged)) apply(merged);
          context.base = remote.payload;
          persist(context);
          if (same(merged, remote.payload)) {
            report(context, "synced");
            return;
          }
          const saved = await writeSnapshot(context, remote.revision, merged);
          if (active !== context) return;
          if (saved) {
            context.base = merged;
            persist(context);
            if (same(merged, read())) {
              report(context, "synced");
              return;
            }
          }
          if (!saved) preference = undefined;
        }
        report(context, "pending");
        schedule(1200);
      } catch {
        report(context, navigator.onLine === false ? "offline" : "error");
      } finally {
        context.busy = false;
      }
    }

    function chooseGuest(shouldImport) {
      if (!active) return;
      if (shouldImport) {
        const local = read();
        const guest = readGuest();
        const names = new Map();
        for (const subject of Object.values({ ...active.guestRemote?.subjects, ...local.subjects })) {
          const name = subject.name.trim().toLowerCase();
          names.set(name, names.has(name) ? null : subject.id);
        }
        const guestSubjects = Object.create(null);
        const transferred = [];
        for (const subject of Object.values(guest.subjects)) {
          const id = names.get(subject.name.trim().toLowerCase()) || subject.id;
          guestSubjects[id] = { ...subject, id };
          transferred.push([subject.id, id]);
        }
        const merged = reconcile(empty(), local, { ...guest, subjects: guestSubjects }, "local", []);
        apply(merged);
        importGuestFiles(transferred).catch(() => {});
      }
      active.guestDecision = shouldImport ? "merged" : "separate";
      persist(active);
      schedule(0);
    }

    window.addEventListener("online", () => schedule(0));
    window.addEventListener("offline", () => report(active, active ? "offline" : "off"));
    window.addEventListener("focus", () => schedule(0));
    setInterval(() => { if (!document.hidden) sync(); }, 30000);
    function changed() {
      if (!active) return;
      if (!active.conflicts && (active.guestDecision || !active.guestRemote)) {
        report(active, navigator.onLine === false ? "offline" : "pending");
      }
      schedule();
    }

    return { setUser, changed, sync, chooseGuest };
  };
})();
