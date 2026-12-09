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

  window.createAttendanceSync = ({ read, apply, switchUser, onStatus, onSynced }) => {
    let active = null;
    let timer;
    let queuedSync = false;
    let queuedPreference;
    let dirty = false;
    let realtimeChannel = null;
    let realtimeClient = null;
    let activePromise = null;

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
            if (active === context) schedule(50);
          })
          .subscribe();
      } catch {
        realtimeChannel = null;
      }
    }

    function schedule(delay = 120, preference) {
      clearTimeout(timer);
      if (active) timer = setTimeout(() => { void sync(preference); }, delay);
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
      const context = user ? { client, user, busy: true, loaded: false, base: { revision: 0, payload: empty() } } : null;
      active = context;
      report(context, context ? "pending" : "off");
      await switchUser(user, client);
      if (context && active === context) {
        context.busy = false;
        setupRealtime(context);
        schedule(0);
      }
    }

    async function sync(preference) {
      const context = active;
      if (!context) return false;
      if (context.busy) {
        queuedSync = true;
        if (preference !== undefined) queuedPreference = preference;
        return activePromise ? activePromise : false;
      }
      if (navigator.onLine === false) {
        report(context, "offline");
        return false;
      }
      if (context.conflicts && !preference) return false;
      context.busy = true;
      report(context, "syncing");
      const task = (async () => {
        try {
          for (let attempt = 0; attempt < 4; attempt++) {
            const remote = await getSnapshot(context);
            if (active !== context) return false;
            const local = read();
            if (!context.loaded && !dirty) {
              context.base = remote;
              context.loaded = true;
              if (!same(local, remote.payload)) apply(remote.payload);
              report(context, "synced");
              return true;
            }
            const conflicts = [];
            const basePayload = context.base?.payload || empty();
            const merged = remote.revision
              ? reconcile(basePayload, local, remote.payload, preference, conflicts)
              : local;
            if (conflicts.length && !preference) {
              context.conflicts = true;
              report(context, "conflict", conflicts);
              return false;
            }
            context.conflicts = false;
            context.loaded = true;
            if (!same(local, merged)) apply(merged);
            context.base = remote;
            if (same(merged, remote.payload)) {
              if (same(merged, read())) {
                dirty = false;
                report(context, "synced");
                return true;
              }
              continue;
            }
            const saved = await writeSnapshot(context, remote.revision, merged);
            if (active !== context) return false;
            if (saved) {
              context.base = { revision: remote.revision + 1, payload: merged };
              if (same(merged, read())) {
                dirty = false;
                report(context, "synced");
                onSynced?.(context.user.id);
                return true;
              }
            }
            if (!saved) preference = undefined;
          }
          report(context, "pending");
          schedule(1200);
          return false;
        } catch {
          report(context, navigator.onLine === false ? "offline" : "error");
          return false;
        } finally {
          context.busy = false;
          if (queuedSync && active === context) {
            const nextPref = queuedPreference;
            queuedSync = false;
            queuedPreference = undefined;
            schedule(0, nextPref);
          }
        }
      })();
      activePromise = task;
      const result = await task;
      if (activePromise === task) activePromise = null;
      return result;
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
    setInterval(() => { if (!document.hidden) void sync(); }, 20000);

    function changed() {
      if (!active) return;
      dirty = true;
      if (!active.conflicts) {
        report(active, navigator.onLine === false ? "offline" : "pending");
      }
      schedule(120);
    }

    async function flush() {
      if (!active) return false;
      clearTimeout(timer);
      return sync();
    }

    return { setUser, changed, sync, flush };
  };
})();
