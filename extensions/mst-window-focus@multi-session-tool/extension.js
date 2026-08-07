/*
 * mst Window Focus
 *
 * GNOME Wayland blocks ordinary processes from focusing windows, so mst (the
 * multi-session dashboard) cannot raise the terminal that hosts a tmux client
 * by itself. This extension is the sanctioned way: it exposes one D-Bus method
 * that activates the window of a given process, and mst calls it after jumping
 * to a tmux session.
 *
 * GNOME Shell 40-44 legacy API (imports.gi). Callers (mst) use:
 *   gdbus call --session --dest org.gnome.Shell \
 *     --object-path /org/mst/WindowFocus \
 *     --method org.mst.WindowFocus1.ActivateWindow <pid>
 */
const { GLib, Gio } = imports.gi;
const Main = imports.ui.main;

const OBJECT_PATH = "/org/mst/WindowFocus";

const IFACE_XML = `
<node>
  <interface name="org.mst.WindowFocus1">
    <method name="Ping">
      <arg type="s" direction="out" name="version"/>
    </method>
    <method name="ActivateWindow">
      <arg type="u" direction="in" name="pid"/>
      <arg type="b" direction="out" name="ok"/>
      <arg type="s" direction="out" name="message"/>
    </method>
  </interface>
</node>`;

function procPpid(pid) {
  try {
    const [, buf] = GLib.file_get_contents(`/proc/${pid}/stat`);
    const s = buf.toString();
    const end = s.lastIndexOf(')');
    return Number(s.slice(end + 2).split(' ')[1]);
  } catch (e) {
    return null;
  }
}

function ancestorSet(pid) {
  const set = new Set();
  let p = pid;
  for (let i = 0; i < 64 && Number.isFinite(p) && p > 1; i++) {
    set.add(p);
    const parent = procPpid(p);
    if (parent == null || parent <= 0) break;
    p = parent;
  }
  return set;
}

class MstWindowFocus {
  enable() {
    this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE_XML, this);
    this._dbus.export(Gio.DBus.session, OBJECT_PATH);
  }

  disable() {
    if (this._dbus) {
      this._dbus.unexport();
      this._dbus = null;
    }
  }

  Ping() {
    return "1";
  }

  ActivateWindow(pid) {
    const window = this._findWindow(pid);
    if (!window) {
      return [false, "no window found for pid " + pid];
    }
    try {
      window.unminimize();
    } catch (e) {
      // already restored
    }
    Main.activateWindow(window, global.get_current_time());
    return [true, "focused"];
  }

  _findWindow(pid) {
    const given = Number(pid);
    if (!Number.isInteger(given) || given <= 0) return null;

    const givenAncestors = ancestorSet(given);
    const workspace = global.workspace_manager.get_active_workspace();

    let fallback = null;
    for (const actor of global.get_window_actors()) {
      const w = actor.meta_window;
      if (!w || w.is_skip_taskbar()) continue;
      // Prefer windows on the active workspace.
      if (w.get_workspace() !== workspace) continue;

      const wp = w.get_pid();
      if (wp === given) return w;
      if (givenAncestors.has(wp)) return w;
      // The window's process may sit *under* the given terminal server pid.
      if (ancestorSet(wp).has(given)) {
        if (!fallback) fallback = w;
      }
    }
    return fallback;
  }
}

function init() {
  return new MstWindowFocus();
}
