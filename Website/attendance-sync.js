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
        .map(key => [key, reconcile(
          base && Object.hasOwn(base, key) ? base[key] : undefined,
          Object.hasOwn(local, key) ? local[key] : undefined,
          Object.hasOwn(remote, key) ? remote[key] : undefined,
          preference, conflicts, [...path, key]
        )])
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

  window.mergeAttendanceState = (base, local, remote) => reconcile(base, local, remote, "local", []);
  window.sameAttendanceState = same;

  window.createAttendanceSync = ({ read, apply, readDevice, persistLocal, switchUser, onStatus }) => {
    let active = null;
    let timer;
    let queuedSync = false;
    let queuedPreference;
    let dirty = false;
    let realtimeChannel = null;
    let realtimeClient = null;

    function report(context, status, conflicts = []) {
      if (active === context) onStatus(status, context?.user || null, conflicts);
    }

    function teardownRealtime() {
      if (realtimeChannel && realtimeClient) {
        try { realtimeClient.removeChannel(realtimeChannel); } catch {}
      }
      realtimeChannel = null;
      realtimeClient = null;
    }

    function setupRealtime(context) {
      teardownRealtime();
      if (!context?.client?.channel || !context?.user?.id) return;
      try {
        realtimeClient = context.client;
        realtimeChannel = context.client
          .channel(`attendance-sync-${context.user.id}`)
          .on("postgres_changes", {
            event: "*",
            schema: "public",
            table: "attendance_sync",
            filter: `user_id=eq.${context.user.id}`,
          }, () => {
            if (active === context) schedule(120);
          })
          .subscribe();
      } catch {
        realtimeChannel = null;
      }
    }

    function schedule(delay = 500, preference) {
      clearTimeout(timer);
      if (active) timer = setTimeout(() => sync(preference), delay);
    }

    async function setUser(client, user) {
      if (active?.user.id === user?.id) {
        if (active) {
          active.user = user;
          active.client = client;
          if (!realtimeChannel) setupRealtime(active);
          if (navigator.onLine !== false) schedule(0);
        } else {
          report(null, "off");
        }
        return;
      }
      clearTimeout(timer);
      teardownRealtime();
      queuedSync = false;
      queuedPreference = undefined;
      dirty = false;
      const context = user ? { client, user, busy: true } : null;
      active = context;
      report(context, context ? "pending" : "off");
      await switchUser(user);
      if (context && active === context) {
        context.busy = false;
        setupRealtime(context);
        schedule(0);
      }
    }

    async function sync(preference) {
      const context = active;
      if (!context) return;
      if (context.busy) {
        queuedSync = true;
        if (preference !== undefined) queuedPreference = preference;
        return;
      }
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
          const device = await readDevice();
          if (active !== context) return;
          if (device?.base?.revision > remote.revision && remote.revision) continue;
          const conflicts = [];
          const local = read();
          const merged = remote.revision
            ? reconcile(device?.base?.payload || empty(), local, remote.payload, preference, conflicts)
            : local;
          if (conflicts.length && !preference) {
            context.conflicts = true;
            report(context, "conflict", conflicts);
            return;
          }
          context.conflicts = false;
          if (!same(local, merged)) apply(merged);
          await persistLocal(remote);
          if (active !== context) return;
          if (same(merged, remote.payload)) {
            if (same(merged, read())) {
              dirty = false;
              report(context, "synced");
              return;
            }
            continue;
          }
          const saved = await writeSnapshot(context, remote.revision, merged);
          if (active !== context) return;
          if (saved) {
            await persistLocal({ revision: remote.revision + 1, payload: merged });
            if (active !== context) return;
            if (same(merged, read())) {
              dirty = false;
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
        if (queuedSync && active === context) {
          const nextPref = queuedPreference;
          queuedSync = false;
          queuedPreference = undefined;
          schedule(0, nextPref);
        }
      }
    }

    function flushOrRefresh() {
      if (!active) return;
      if (document.hidden) {
        if (dirty && !active.conflicts) schedule(0);
      } else {
        schedule(0);
      }
    }

    window.addEventListener("online", () => schedule(0));
    window.addEventListener("offline", () => report(active, active ? "offline" : "off"));
    window.addEventListener("focus", () => schedule(0));
    window.addEventListener("pageshow", () => schedule(0));
    window.addEventListener("pagehide", () => {
      if (active && dirty && !active.conflicts) schedule(0);
    });
    document.addEventListener("visibilitychange", flushOrRefresh);
    setInterval(() => { if (!document.hidden) sync(); }, 20000);
    function changed() {
      if (!active) return;
      dirty = true;
      if (!active.conflicts) {
        report(active, navigator.onLine === false ? "offline" : "pending");
      }
      schedule();
    }

    return { setUser, changed, sync };
  };
})();
