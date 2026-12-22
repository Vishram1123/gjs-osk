import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Shell from 'gi://Shell';
import Pango from 'gi://Pango';


import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as KeyboardManager from 'resource:///org/gnome/shell/misc/keyboardManager.js';
import * as IBusManager from 'resource:///org/gnome/shell/misc/ibusManager.js';
import * as KeyboardUI from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as InputSourceManager from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js'
const [major, minor] = Config.PACKAGE_VERSION.split('.').map(s => Number(s));
import { Dialog } from 'resource:///org/gnome/shell/ui/dialog.js';
let EdgeDragAction = null;
if (major < 49) {
    try {
        const edgedragimport = await import('resource:///org/gnome/shell/ui/edgeDragAction.js')
        EdgeDragAction = edgedragimport ?? null
    } catch { }
}
import { Extension, gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

const State = {
    OPENED: 0,
    CLOSED: 1,
    OPENING: 2,
    CLOSING: 3,
};

class KeyboardMenuToggle extends QuickSettings.QuickMenuToggle {
    static {
        GObject.registerClass(this);
    }

    constructor(extensionObject) {
        super({
            title: _('Screen Keyboard'),
            iconName: 'input-keyboard-symbolic',
            toggleMode: true,
        });

        this.extensionObject = extensionObject;
        this.settings = extensionObject.getSettings();

        this.menu.setHeader('input-keyboard-symbolic', _('Screen Keyboard'), _('Opening Mode'));
        this._itemsSection = new PopupMenu.PopupMenuSection();
        this._itemsSection.addMenuItem(new PopupMenu.PopupImageMenuItem(_('Never'), this.settings.get_int("enable-tap-gesture") == 0 ? 'emblem-ok-symbolic' : null));
        this._itemsSection.addMenuItem(new PopupMenu.PopupImageMenuItem(_("Only on Touch"), this.settings.get_int("enable-tap-gesture") == 1 ? 'emblem-ok-symbolic' : null));
        this._itemsSection.addMenuItem(new PopupMenu.PopupImageMenuItem(_("Always"), this.settings.get_int("enable-tap-gesture") == 2 ? 'emblem-ok-symbolic' : null));
        this._itemsSection.addMenuItem(new PopupMenu.PopupImageMenuItem(_("Only on Touch in Tablet Mode"), this.settings.get_int("enable-tap-gesture") == 3 ? 'emblem-ok-symbolic' : null));
        for (var i in this._itemsSection._getMenuItems()) {
            const item = this._itemsSection._getMenuItems()[i]
            const num = Number(i)
            item.connect('activate', () => this.settings.set_int("enable-tap-gesture", num))
        }

        this.menu.addMenuItem(this._itemsSection);
        this.settings.bind('indicator-enabled',
            this, 'checked',
            Gio.SettingsBindFlags.DEFAULT);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const settingsItem = this.menu.addAction(_('More Settings'),
            () => this.extensionObject.openPreferences());
        settingsItem.visible = Main.sessionMode.allowSettings;
        this.menu._settingsActions[this.extensionObject.uuid] = settingsItem;
    }

    _refresh() {
        for (var i in this._itemsSection._getMenuItems()) {
            this._itemsSection._getMenuItems()[i].setIcon(this.settings.get_int("enable-tap-gesture") == i ? 'emblem-ok-symbolic' : null)
        }
    }
};


let keycodes;
let layouts;
let currentMonitorId = 0;
let extract_dir = GLib.get_user_cache_dir() + "/gjs-osk";

function isEventInActor(actor, event) {
    if (actor === null || !actor.visible || !actor.mapped)
        return false;
    let [x, y] = event.get_coords();
    let [actorX, actorY] = actor.get_transformed_position();
    let [actorW, actorH] = actor.get_transformed_size();
    return x >= actorX && x <= actorX + actorW && y >= actorY && y <= actorY + actorH;
}

function setOskCompletion(enabled) {
    try {
        IBusManager.getIBusManager().setCompletionEnabled(enabled)
            .then(() => Main.inputMethod.update())
            .catch(logError);
    } catch (e) { }
}

function loadFile(path) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).load_contents_async(null, (file, res) => {
            try {
                resolve(file.load_contents_finish(res)[1]);
            } catch (e) {
                reject(e);
            }
        });
    });
}

function normalizeCustomLayouts(rawValue) {
    try {
        const parsed = JSON.parse(rawValue || "[]");
        if (Array.isArray(parsed) && parsed.length > 0 && Array.isArray(parsed[0]) && typeof parsed[parsed.length - 1] === 'object' && !Array.isArray(parsed[parsed.length - 1])) {
            return [JSON.stringify(parsed)];
        }
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        logError(e);
        return [];
    }
}

// [insert handwriting 1]

export default class GjsOskExtension extends Extension {
    _openKeyboard(instant) {
        if (this.Keyboard.state == State.CLOSED || this.Keyboard.state == State.CLOSING) {
            this.Keyboard.open(null, !instant ? null : true);
            this.openBit.set_boolean('keyboard-visible', true);
        }
    }

    _closeKeyboard(instant) {
        if (this.Keyboard.state == State.OPENED || this.Keyboard.state == State.OPENING) {
            this.Keyboard.close(!instant ? null : true);
            this.openBit.set_boolean('keyboard-visible', false);
        }
    }

    _toggleKeyboard(instant = false) {
        if (!this.Keyboard.opened) {
            this._openKeyboard(instant);
            this.Keyboard.openedFromButton = true;
        } else {
            this._closeKeyboard(instant);
        }
    }


    _rebuildToggle() {
        try {
            if (this._toggle) {
                this._quick_settings_indicator.quickSettingsItems =
                    this._quick_settings_indicator.quickSettingsItems.filter(item => item !== this._toggle);
            this._toggle.destroy();
            }
        } catch (e) { }
        this._toggle = new KeyboardMenuToggle(this);
        this._quick_settings_indicator.quickSettingsItems.push(this._toggle);
    }

    _onWake() {
        this._rebuildToggle();
        if (typeof this.refresh === 'function') {
        this.refresh();
        }
    }

    _isTabletMode() {
        let seat = this._seat ?? global.stage.context?.get_backend?.()?.get_default_seat?.() ?? null;
        return seat?.get_touch_mode?.() ?? false;
    }

    _onPanelState(state) {
        let tapMode = this.settings.get_int("enable-tap-gesture");
        if (this.Keyboard == null || tapMode == 0)
            return;
        let enabled;
        if (state == Clutter.InputPanelState.OFF)
            enabled = false;
        else if (state == Clutter.InputPanelState.ON)
            enabled = true;
        else if (state == Clutter.InputPanelState.TOGGLE)
            enabled = !(this.Keyboard.state == State.OPENED || this.Keyboard.state == State.OPENING);
        else
            return;
        if (!enabled && state == Clutter.InputPanelState.OFF && GLib.get_monotonic_time() - this._lastKbPress < 1000000) {
            let prev = this.Keyboard.prevKeyFocus;
            if (prev != null && prev.mapped && (global.stage.key_focus == null || this.Keyboard.contains(global.stage.key_focus)))
                global.stage.key_focus = prev;
            return;
        }
        if (enabled && state != Clutter.InputPanelState.TOGGLE) {
            if (tapMode == 1 && !this._lastDeviceTouch)
                return;
            if (tapMode == 3 && (!this._lastDeviceTouch || !this._isTabletMode()))
                return;
            if (!this.Keyboard.opened) {
                if (this._windowGrabActive || this._tapMoved)
                    return;
                if (this._lastWindowGrabEndTime > 0 && this._lastTapTime <= this._lastWindowGrabEndTime)
                    return;
                if (this._lastTapWindow != null && this._tapWindowRect != null) {
                    try {
                        let r = this._lastTapWindow.get_frame_rect();
                        if (Math.abs(r.x - this._tapWindowRect.x) > 4 ||
                            Math.abs(r.y - this._tapWindowRect.y) > 4 ||
                            Math.abs(r.width - this._tapWindowRect.w) > 4 ||
                            Math.abs(r.height - this._tapWindowRect.h) > 4)
                            return;
                    } catch { }
                }
                if (this.settings.get_boolean("require-direct-focus")) {
                    let wasAlreadyFocused = this._lastTapTime > 0 && (this._lastTapTime - this._windowFocusTime) > 500000;
                    if (!wasAlreadyFocused)
                        return;
                }
                if (this._touchDown) {
                    this._pendingTouchOpen = true;
                    return;
                }
            }
        }
        if ((Main.inputMethod.contentHints & (Clutter.InputContentHintFlags.INHIBIT_OSK ?? 0)) != 0)
            enabled = false;
        if (!enabled)
            this._pendingTouchOpen = false;
        if (!enabled && state != Clutter.InputPanelState.TOGGLE && this.Keyboard.openedFromButton)
            return;
        if (enabled)
            this._openKeyboard();
        else
            this._closeKeyboard();
    }

    _clearTapStateTimeout() {
        if (this._tapStateTimeout !== null) {
            clearTimeout(this._tapStateTimeout);
            this._tapStateTimeout = null;
        }
    }

    _onTap(ac, tapY) {
        if (this.Keyboard != null && this.Keyboard.contains(ac)) {
            this._lastKbPress = GLib.get_monotonic_time();
            return;
        }
        if (this._windowGrabActive)
            return;
        this._clearTapStateTimeout();
        this._lastTapTime = GLib.get_monotonic_time();
        this._lastTapText = ac instanceof Clutter.Text;
        let winActor = ac;
        while (winActor != null && !winActor.meta_window)
            winActor = winActor.get_parent();
        this._lastTapWindow = winActor?.meta_window ?? null;
        if (this._lastTapWindow != null) {
            try {
                let r = this._lastTapWindow.get_frame_rect();
                this._tapWindowRect = { x: r.x, y: r.y, w: r.width, h: r.height };
            } catch {
                this._tapWindowRect = null;
            }
        } else {
            this._tapWindowRect = null;
        }
        let imFocus = Main.inputMethod.currentFocus;
        if (!this._lastTapText && this._lastTapWindow !== null && this._lastTapWindow === global.display.focus_window && this.Keyboard != null && !this.Keyboard.opened && imFocus != null && imFocus.is_focused() && this._caretRect != null) {
            if (tapY >= this._caretRect.y - 1.5 * this._caretRect.h && tapY <= this._caretRect.y + 2.5 * this._caretRect.h) {
                this._tapStateTimeout = setTimeout(() => {
                    this._tapStateTimeout = null;
                    let focus = Main.inputMethod.currentFocus;
                    if (focus != null && focus.is_focused() && !this._windowGrabActive && !this._tapMoved)
                        this._onPanelState(Clutter.InputPanelState.ON);
                }, 150);
            }
        }
    }

    _disconnectInput() {
        if (this.tapConnect && GObject.signal_handler_is_connected(global.stage, this.tapConnect))
            global.stage.disconnect(this.tapConnect)
        this.tapConnect = null;
        if (this.openInterval !== null) {
            clearInterval(this.openInterval);
            this.openInterval = null;
        }
        if (this._pointerInterval) {
            clearInterval(this._pointerInterval);
            this._pointerInterval = 0;
        }
        if (this._panelStateId) {
            Main.inputMethod.disconnect(this._panelStateId);
            this._panelStateId = 0;
        }
        if (this._caretId) {
            Main.inputMethod.disconnect(this._caretId);
            this._caretId = 0;
        }
        this._clearTapStateTimeout();
        if (this._touchModeId && this._seat) {
            this._seat.disconnect(this._touchModeId);
            this._touchModeId = 0;
        }
        this._seat = null;
        if (this._focusWindowId) {
            global.display.disconnect(this._focusWindowId);
            this._focusWindowId = 0;
        }
        if (this._grabOpBeginId) {
            global.display.disconnect(this._grabOpBeginId);
            this._grabOpBeginId = 0;
        }
        if (this._grabOpEndId) {
            global.display.disconnect(this._grabOpEndId);
            this._grabOpEndId = 0;
        }
        this._activeTouchSlots?.clear();
    }

    open_interval() {
        this._disconnectInput();
        this._seat = global.stage.context?.get_backend?.()?.get_default_seat?.() ?? null;
        this._lastDeviceTouch = false;
        this._lastTouchTime = 0;
        this._noFocusTicks = 0;
        this._lastImFocus = null;
        this._lastKbPress = 0;
        this._lastTapTime = 0;
        this._lastTapText = false;
        this._lastTapWindow = null;
        this._tapWindowRect = null;
        this._caretRect = null;
        this._windowGrabActive = false;
        this._lastWindowGrabEndTime = 0;
        this._touchDown = false;
        this._buttonDown = false;
        this._pendingTouchOpen = false;
        this._tapMoved = false;
        this._tapStartCoords = null;
        this._activeTouchSlots = new Set();
        let currentFocusWindow = global.display.focus_window;
        if (this._lastWindow !== currentFocusWindow || this._windowFocusTime == null) {
            this._lastWindow = currentFocusWindow;
            this._windowFocusTime = GLib.get_monotonic_time();
        }
        this._focusWindowId = global.display.connect('notify::focus-window', () => {
            let win = global.display.focus_window;
            if (win !== this._lastWindow) {
                this._lastWindow = win;
                this._windowFocusTime = GLib.get_monotonic_time();
            }
        });
        this._grabOpBeginId = global.display.connect('grab-op-begin', () => {
            this._windowGrabActive = true;
            this._pendingTouchOpen = false;
            this._touchDown = false;
            this._buttonDown = false;
            this._tapMoved = true;
            this._tapStartCoords = null;
            this._activeTouchSlots.clear();
            this._clearTapStateTimeout();
            this._lastTapTime = 0;
            this._lastTapWindow = null;
            this._tapWindowRect = null;
        });
        this._grabOpEndId = global.display.connect('grab-op-end', () => {
            this._windowGrabActive = false;
            this._lastWindowGrabEndTime = GLib.get_monotonic_time();
            this._pendingTouchOpen = false;
            this._touchDown = false;
            this._buttonDown = false;
            this._tapStartCoords = null;
            this._activeTouchSlots.clear();
            this._clearTapStateTimeout();
            this._lastTapTime = 0;
            this._lastTapWindow = null;
            this._tapWindowRect = null;
        });
        if (this._seat != null) {
            this._touchModeId = this._seat.connect('notify::touch-mode', () => {
                if (!this._isTabletMode() &&
                    this.settings?.get_int("enable-tap-gesture") == 3 &&
                    this.Keyboard?.opened &&
                    !this.Keyboard.openedFromButton &&
                    !this.Keyboard._dragging) {
                    this._closeKeyboard();
                }
            });
        }
        this._caretId = Main.inputMethod.connect('cursor-location-changed', (_im, rect) => {
            this._caretRect = { y: rect.origin.y, h: Math.max(rect.size.height, 1) };
        });
        this._panelStateId = Main.inputMethod.connect('input-panel-state', (_im, state) => this._onPanelState(state));
        this._pointerDown = false;
        this._pointerInterval = setInterval(() => {
            let [x, y, mods] = global.get_pointer();
            let down = (mods & Clutter.ModifierType.BUTTON1_MASK) != 0;
            if (down && !this._pointerDown && this.Keyboard != null) {
                let recentTouch = (GLib.get_monotonic_time() - this._lastTouchTime) < 1000000;
                if (!recentTouch && !this._windowGrabActive) {
                    this._lastDeviceTouch = false;
                    let ac = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                    if (ac != null)
                        this._onTap(ac, y);
                }
            }
            this._pointerDown = down;
        }, 50);
        this.openInterval = setInterval(() => {
            if (this.Keyboard != null) {
                if (global.stage.key_focus != null && this.Keyboard.contains(global.stage.key_focus) && this.Keyboard.prevKeyFocus != null) {
                    global.stage.key_focus = this.Keyboard.prevKeyFocus
                }
                this.Keyboard.get_parent().set_child_at_index(this.Keyboard, this.Keyboard.get_parent().get_n_children() - 1);
                this.Keyboard.set_child_at_index(this.Keyboard.box, this.Keyboard.get_n_children() - 1);
                this.Keyboard.updateEdgeStrip();
                let imFocus = Main.inputMethod.currentFocus;
                let imFocused = imFocus != null && imFocus.is_focused();
                if (imFocused && imFocus !== this._lastImFocus && !this._windowGrabActive && !this._tapMoved && GLib.get_monotonic_time() - this._lastTapTime < 3000000 && !this._lastTapText && this._lastTapWindow !== null && this._lastTapWindow === global.display.focus_window && !Main.overview.visible)
                    this._onPanelState(Clutter.InputPanelState.ON);
                this._lastImFocus = imFocused ? imFocus : null;
                let tabletModeBlocked = this.settings.get_int("enable-tap-gesture") == 3 && !this._isTabletMode();
                if (this.Keyboard.opened && !this.Keyboard.openedFromButton && !this.Keyboard._dragging && (!imFocused || tabletModeBlocked)) {
                    this._noFocusTicks++;
                    if (this._noFocusTicks >= 3)
                        this._closeKeyboard();
                } else {
                    this._noFocusTicks = 0;
                }
            }
        }, 300);
        this._forwardingEvent = false;
        this.tapConnect = global.stage.connect("captured-event", (_actor, event) => {
            if (this._forwardingEvent) {
                return Clutter.EVENT_PROPAGATE;
            }
            let type = event.type();
            let sourceType = (event.get_source_device?.() ?? event.get_device?.())?.get_device_type?.();
            let isTouch = (type >= Clutter.EventType.TOUCH_BEGIN && type <= Clutter.EventType.TOUCH_CANCEL)
                || sourceType === Clutter.InputDeviceType.TOUCHSCREEN_DEVICE;
            let ac = null;
            if (isTouch) {
                let now = GLib.get_monotonic_time();
                let prevTouchTime = this._lastTouchTime;
                this._lastDeviceTouch = true;
                this._lastTouchTime = now;
                ac = global.stage.get_event_actor(event);
                let inKeyboard = ac != null && this.Keyboard != null && this.Keyboard.contains(ac);
                if (!inKeyboard) {
                    let slot = event.get_event_sequence?.()?.get_slot?.() ?? 0;
                    if (type === Clutter.EventType.TOUCH_BEGIN) {
                        if (this._activeTouchSlots.size > 0 && (now - prevTouchTime) > 1500000)
                            this._activeTouchSlots.clear();
                        this._activeTouchSlots.add(slot);
                        this._touchDown = true;
                        if (this._activeTouchSlots.size > 1) {
                            this._tapMoved = true;
                            this._pendingTouchOpen = false;
                            this._clearTapStateTimeout();
                        } else {
                            this._tapMoved = false;
                            this._pendingTouchOpen = false;
                            this._tapStartCoords = event.get_coords();
                        }
                    } else if (type === Clutter.EventType.TOUCH_UPDATE) {
                        if (this._tapStartCoords != null && !this._tapMoved) {
                            let [x, y] = event.get_coords();
                            if (Math.hypot(x - this._tapStartCoords[0], y - this._tapStartCoords[1]) > 16) {
                                this._tapMoved = true;
                                this._pendingTouchOpen = false;
                                this._clearTapStateTimeout();
                            }
                        }
                    } else if (type === Clutter.EventType.TOUCH_END) {
                        this._activeTouchSlots.delete(slot);
                        this._touchDown = this._activeTouchSlots.size > 0;
                        if (!this._touchDown) {
                            this._tapStartCoords = null;
                            if (this._pendingTouchOpen && !this._tapMoved && !this._windowGrabActive) {
                                this._pendingTouchOpen = false;
                                let focus = Main.inputMethod.currentFocus;
                                if (focus != null && focus.is_focused())
                                    this._onPanelState(Clutter.InputPanelState.ON);
                            } else {
                                this._pendingTouchOpen = false;
                            }
                        }
                    } else if (type === Clutter.EventType.TOUCH_CANCEL) {
                        this._activeTouchSlots.delete(slot);
                        this._touchDown = this._activeTouchSlots.size > 0;
                        this._tapStartCoords = null;
                        this._tapMoved = true;
                        this._pendingTouchOpen = false;
                        this._clearTapStateTimeout();
                    }
                }
            } else if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE || type === Clutter.EventType.SCROLL) {
                let isEmulated = event.is_pointer_emulated?.() ?? false;
                let isPointerDev = sourceType === Clutter.InputDeviceType.POINTER_DEVICE
                    || sourceType === Clutter.InputDeviceType.TOUCHPAD_DEVICE;
                if (!isEmulated && (isPointerDev || (GLib.get_monotonic_time() - this._lastTouchTime) >= 1000000))
                    this._lastDeviceTouch = false;
                ac = global.stage.get_event_actor(event);
                let inKeyboard = ac != null && this.Keyboard != null && this.Keyboard.contains(ac);
                if (!isEmulated && !inKeyboard) {
                    if (type === Clutter.EventType.BUTTON_PRESS) {
                        this._buttonDown = true;
                        this._tapMoved = false;
                        this._tapStartCoords = event.get_coords();
                    } else if (type === Clutter.EventType.BUTTON_RELEASE) {
                        this._buttonDown = false;
                        this._tapStartCoords = null;
                    }
                }
            } else if (type === Clutter.EventType.MOTION) {
                ac = global.stage.get_event_actor(event);
                if (this._buttonDown && this._tapStartCoords != null && !this._tapMoved) {
                    let [x, y] = event.get_coords();
                    if (Math.hypot(x - this._tapStartCoords[0], y - this._tapStartCoords[1]) > 16) {
                        this._tapMoved = true;
                        this._clearTapStateTimeout();
                    }
                }
            }
            if (ac != null && (type == Clutter.EventType.BUTTON_PRESS || type == Clutter.EventType.TOUCH_BEGIN))
                this._onTap(ac, event.get_coords()[1]);
            if (major >= 51 && ac != null && this.Keyboard != null && this.Keyboard.opened && !this.Keyboard._dragging && this.Keyboard.contains(ac)) {
                this._forwardingEvent = true;
                try {
                    ac.event(event, true);
                    ac.event(event, false);
                } finally {
                    this._forwardingEvent = false;
                }
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        })
    }

    fail(error, method = null, instance = null) {
        Main.notifyError("Error with extension GJS-OSK"
            + (instance != null || method != null ? " in " : "")
            + (instance != null ? instance + "." : "")
            + (method != null ? method + "\n" : ""),
            error.message
            + "\n" + error.stack);
    }

    enable() {
        this.settings = this.getSettings();
        if (this.settings == null) {
            return;
        }
        this.disableEdgeSwipeSettings = this.settings.get_boolean("disable-edge-swipe");
        this.darkSchemeSettings = this.getSettings("org.gnome.desktop.interface");
        this.inputLanguageSettings = InputSourceManager.getInputSourceManager();
        this.gnomeKeyboardSettings = this.getSettings('org.gnome.desktop.a11y.applications');
        this.isGnomeKeyboardEnabled = this.gnomeKeyboardSettings.get_boolean('screen-keyboard-enabled');
        this.gnomeKeyboardSettings.set_boolean('screen-keyboard-enabled', false)
        this.isGnomeKeyboardEnabledHandler = this.gnomeKeyboardSettings.connect('changed', () => {
            this.gnomeKeyboardSettings.set_boolean('screen-keyboard-enabled', false)
        });
        this.settings.scheme = ""
        if (this.darkSchemeSettings.get_string("color-scheme") == "prefer-dark")
            this.settings.scheme = "-dark"
        this.openBit = this.settings.get_child("indicator");

        this.openPrefs = () => { this.openPreferences() }

        let rawCustomLayouts = this.settings.get_string("custom-layout") || "[]";
        this.customLayouts = normalizeCustomLayouts(rawCustomLayouts);
        if (this.customLayouts.length > 0) {
            try {
                const parsed = JSON.parse(rawCustomLayouts);
                if (!(Array.isArray(parsed) && parsed.length > 0 && Array.isArray(parsed[0]) && typeof parsed[parsed.length - 1] === 'object' && !Array.isArray(parsed[parsed.length - 1]))) {
                    this.settings.set_string("custom-layout", JSON.stringify(this.customLayouts));
                }
            } catch (_e) {
                this.settings.set_string("custom-layout", JSON.stringify(this.customLayouts));
            }
        }

        let refresh = () => {
            (async () => {
                // [insert handwriting 2]
                let rawCustomLayouts = this.settings.get_string("custom-layout") || "[]";
                this.customLayouts = normalizeCustomLayouts(rawCustomLayouts);
                if (this.customLayouts.length > 0) {
                    try {
                        const parsed = JSON.parse(rawCustomLayouts);
                        if (!(Array.isArray(parsed) && parsed.length > 0 && Array.isArray(parsed[0]) && typeof parsed[parsed.length - 1] === 'object' && !Array.isArray(parsed[parsed.length - 1]))) {
                            this.settings.set_string("custom-layout", JSON.stringify(this.customLayouts));
                        }
                    } catch (_e) {
                        this.settings.set_string("custom-layout", JSON.stringify(this.customLayouts));
                    }
                }
                let prevOpenState = false;
                if (this.Keyboard != null) {
                    prevOpenState = this.Keyboard.opened;
                }
                let currentMonitors = this.settings.get_string("default-monitor").split(";")
                let currentMonitorMap = {};
                let monitors = Main.layoutManager.monitors;
                if (Main.layoutManager.primaryMonitor == null) {
                    this.waitRefresh = setTimeout(refresh, 1000)
                    return;
                }
                for (var i of currentMonitors) {
                    let tmp = i.split(":");
                    currentMonitorMap[tmp[0]] = tmp[1] + "";
                }
                if (!Object.keys(currentMonitorMap).includes(monitors.length + "")) {
                    let allConfigs = Object.keys(currentMonitorMap).map(Number.parseInt).sort();
                    currentMonitorMap[monitors.length + ""] = allConfigs[allConfigs.length - 1];
                }
                try {
                    currentMonitorId = global.backend.get_monitor_manager().get_monitor_for_connector(currentMonitorMap[monitors.length + ""]);
                    if (currentMonitorId == -1) {
                        currentMonitorId = 0;
                    }
                } catch {
                    currentMonitorId = 0;
                }
                const fileExists = async (file) => {
                    try {
                        return await new Promise((resolve) => {
                            file.query_info_async(
                                '*',
                                Gio.FileQueryInfoFlags.NONE,
                                GLib.PRIORITY_DEFAULT,
                                null,
                                (source, res) => {
                                    try {
                                        source.query_info_finish(res);
                                        resolve(true);
                                    } catch (e) {
                                        resolve(false);
                                    }
                                }
                            );
                        });
                    } catch (e) {
                        return false;
                    }
                };

                const ensureDirectory = async (dir) => {
                    try {
                        if (!(await fileExists(dir))) {
                            await new Promise((resolve, reject) => {
                                dir.make_directory_async(GLib.PRIORITY_DEFAULT, null, (source, res) => {
                                    try {
                                        source.make_directory_finish(res);
                                        resolve();
                                    } catch (e) {
                                        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)) {
                                            reject(e);
                                        } else {
                                            resolve();
                                        }
                                    }
                                });
                            });
                        }
                        return true;
                    } catch (e) {
                        console.error(`Failed to create directory ${dir.get_path()}: ${e.message}`);
                        return false;
                    }
                };

                const runCommand = (argv) => {
                    return new Promise((resolve) => {
                        const proc = Gio.Subprocess.new(
                            argv,
                            Gio.SubprocessFlags.STDOUT_PIPE |
                            Gio.SubprocessFlags.STDERR_PIPE
                        );
                        proc.wait_check_async(null, (source, res) => {
                            try {
                                const success = source.wait_check_finish(res);
                                resolve(success);
                            } catch (e) {
                                console.error(`Command failed: ${argv.join(' ')}`);
                                resolve(false);
                            }
                        });
                    });
                };

                const extractKeycodes = async () => {
                    const baseDir = Gio.File.new_for_path(extract_dir);
                    const keycodesDir = Gio.File.new_for_path(extract_dir + "/keycodes");
                    const layoutId = KeyboardManager.getKeyboardManager().currentLayout?.id || "us";
                    const targetFile = Gio.File.new_for_path(`${extract_dir}/keycodes/${layoutId}.json`);

                    if (await fileExists(targetFile)) {
                        return true;
                    }

                    if (!(await ensureDirectory(baseDir))) {
                        console.error("Failed to create base directory");
                        return false;
                    }

                    if (!(await ensureDirectory(keycodesDir))) {
                        console.error("Failed to create keycodes directory");
                        return false;
                    }

                    try {
                        const success = await runCommand([
                            "tar",
                            "-Jxf",
                            this.path + "/keycodes.tar.xz",
                            "-C",
                            keycodesDir.get_path(),
                            "--strip-components=1"
                        ]);

                        if (!success) {
                            throw new Error("Failed to extract keycodes archive");
                        }

                        if (!(await fileExists(targetFile))) {
                            throw new Error("Keycodes file not found after extraction");
                        }

                        return true;
                    } catch (error) {
                        console.error(`Error extracting keycodes: ${error.message}`);
                        return false;
                    }
                };

                const initializeKeyboard = async () => {
                    const layoutId = KeyboardManager.getKeyboardManager().currentLayout?.id || "us";
                    const keycodesPath = GLib.build_filenamev([
                        extract_dir,
                        "keycodes",
                        `${layoutId}.json`
                    ]);

                    keycodes = JSON.parse(new TextDecoder().decode(await loadFile(keycodesPath)));
                    if (layouts == null)
                        layouts = JSON.parse(new TextDecoder().decode(await loadFile(this.path + '/physicalLayouts.json')));

                    if (this.Keyboard) {
                        this.Keyboard.destroy();
                        this.Keyboard = null;
                    }

                    if (this.settings == null) {
                        return;
                    }

                    function withErrorHandler(TargetClass, handler) {
                        return new Proxy(TargetClass, {
                            construct(Target, args) {
                                const instance = new Target(...args);
                                for (const key of Object.getOwnPropertyNames(Target.prototype)) {
                                    const fn = instance[key];
                                    if (typeof fn === "function" && key !== "constructor") {
                                        instance[key] = (...fnArgs) => {
                                            try {
                                                const res = fn.apply(instance, fnArgs);
                                                if (res instanceof Promise) {
                                                    return res.catch(err => handler(err, key, instance));
                                                }
                                                return res;
                                            } catch (err) {
                                                handler(err, key, instance);
                                            }
                                        };
                                    }
                                }

                                return instance;
                            }
                        });
                    }
                    const SafeKeyboard = withErrorHandler(Keyboard, this.fail);
                    this.Keyboard = new SafeKeyboard(this.settings, this);
                    this.Keyboard.refresh = refresh;
                    if (prevOpenState) {
                        this.Keyboard.open(null, true);
                        this.openBit.set_boolean('keyboard-visible', true);
                    }
                };
                await extractKeycodes();
                await initializeKeyboard();
            })().catch(this.fail)
        }
        this.refresh = refresh;
        refresh()

        this._originalLastDeviceIsTouchscreen = KeyboardUI.KeyboardManager.prototype._lastDeviceIsTouchscreen;
        KeyboardUI.KeyboardManager.prototype._lastDeviceIsTouchscreen = () => { return false };

        this._indicator = null;
        this.openInterval = null;
        if (this.settings.get_boolean("indicator-enabled")) {
            this._indicator = new PanelMenu.Button(0, "GJS OSK Indicator", true);
            let icon = new St.Icon({
                gicon: new Gio.ThemedIcon({
                    name: 'input-keyboard-symbolic'
                }),
                style_class: 'system-status-icon'
            });
            this._indicator.add_child(icon);
            this._indicator.clear_actions();
            this._indicator.connect("button-press-event", () => {
                this._toggleKeyboard();
                return Clutter.EVENT_STOP;
            });
            this._indicator.connect("touch-event", (_actor, event) => {
                if (event.type() == Clutter.EventType.TOUCH_END) {
                    this._toggleKeyboard();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
            Main.panel.addToStatusArea("GJS OSK Indicator", this._indicator);
        }

        this._toggle = new KeyboardMenuToggle(this);
        this._quick_settings_indicator = new QuickSettings.SystemIndicator();
        this._quick_settings_indicator.quickSettingsItems.push(this._toggle);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._quick_settings_indicator);
        this.open_interval();

        this.keyboardVisibilityHandler = this.openBit.connect('changed::keyboard-visible', () => {
            const shouldBeVisible = this.openBit.get_boolean('keyboard-visible');
            if (shouldBeVisible !== this.Keyboard?.opened) {
                this._toggleKeyboard(true);
            }
        });

        this.openFromCommandHandler = this.openBit.connect("changed::opened", () => {
            if (this.openBit.get_boolean("opened")) {
                this.openBit.set_boolean("opened", false);
                this._toggleKeyboard();
            }
        });

        if (this.openBit.get_boolean('keyboard-visible') && this.Keyboard) {
            this._openKeyboard(true);
        }
        let settingsChanged = () => {
            if (this.darkSchemeSettings.get_string("color-scheme") == "prefer-dark")
                this.settings.scheme = "-dark"
            else
                this.settings.scheme = ""
            refresh()
            this._toggle._refresh();
            if (this.settings.get_boolean("indicator-enabled")) {
                if (this._indicator != null) {
                    this._indicator.destroy();
                    this._indicator = null;
                }
                this._indicator = new PanelMenu.Button(0.0, "GJS OSK Indicator", true);
                let icon = new St.Icon({
                    gicon: new Gio.ThemedIcon({
                        name: 'input-keyboard-symbolic'
                    }),
                    style_class: 'system-status-icon'
                });
                this._indicator.add_child(icon);

                this._indicator.clear_actions();
                this._indicator.connect("button-press-event", () => {
                    this._toggleKeyboard();
                    return Clutter.EVENT_STOP;
                });
                this._indicator.connect("touch-event", (_actor, event) => {
                    if (event.type() == Clutter.EventType.TOUCH_END) {
                        this._toggleKeyboard();
                        return Clutter.EVENT_STOP;
                    }
                    return Clutter.EVENT_PROPAGATE;
                });
                Main.panel.addToStatusArea("GJS OSK Indicator", this._indicator);
            } else {
                if (this._indicator != null) {
                    this._indicator.destroy();
                    this._indicator = null;
                }
            }
            this.open_interval();
            let disableEdgeSwipe = this.settings.get_boolean("disable-edge-swipe");
            if (this.disableEdgeSwipeSettings !== disableEdgeSwipe) {
                this.disableEdgeSwipeSettings = disableEdgeSwipe;
                if (disableEdgeSwipe) {
                    if (EdgeDragAction != null) {
                        global.stage.remove_action_by_name('osk');
                    } else {
                        global.stage.remove_action_by_name('GJS-OSK Edge Drag Action');
                    }
                } else {
                    if (this.Keyboard != null && this.Keyboard.bottomDragAction != null) {
                        if (EdgeDragAction != null) {
                            global.stage.add_action_full('osk', Clutter.EventPhase.CAPTURE, this.Keyboard.bottomDragAction);
                        } else {
                            global.stage.add_action(this.Keyboard.bottomDragAction);
                        }
                    }
                }
            }
        }
        this.settingsHandlers = [
            this.settings.connect("changed", settingsChanged),
            this.darkSchemeSettings.connect("changed", (_, key) => { if (key == "color-scheme") settingsChanged() }),
            this.inputLanguageSettings.connect("current-source-changed", settingsChanged)
        ];
    }

    disable() {
        if (this.waitRefresh) {
            clearTimeout(this.waitRefresh);
            this.waitRefresh = null;
        }
        this.gnomeKeyboardSettings.disconnect(this.isGnomeKeyboardEnabledHandler)
        this.gnomeKeyboardSettings.set_boolean('screen-keyboard-enabled', this.isGnomeKeyboardEnabled);

        this._quick_settings_indicator.quickSettingsItems.forEach(item => item.destroy());
        this._quick_settings_indicator.destroy();
        this._quick_settings_indicator = null;

        if (this._indicator !== null) {
            this._indicator.destroy();
            this._indicator = null;
        }
        if (this.Keyboard != null)
            this.Keyboard.destroy();
        setOskCompletion(false);
        this.settings.disconnect(this.settingsHandlers[0]);
        this.darkSchemeSettings.disconnect(this.settingsHandlers[1])
        this.inputLanguageSettings.disconnect(this.settingsHandlers[2])
        this.settings = null;
        this.darkSchemeSettings = null;
        this.inputLanguageSettings = null;
        this.gnomeKeyboardSettings = null;
        if (this.keyboardVisibilityHandler) {
            this.openBit.disconnect(this.keyboardVisibilityHandler);
            this.keyboardVisibilityHandler = null;
        }
        if (this.openFromCommandHandler) {
            this.openBit.disconnect(this.openFromCommandHandler);
            this.openFromCommandHandler = null;
        }
        this.openBit = null;
        this._disconnectInput();
        if (this._toggle !== null) {
            try {
                this._toggle.destroy()
            } catch { }
            this._toggle = null
        }
        this.settings = null
        this.Keyboard = null
        keycodes = null
        layouts = null
        if (this._originalLastDeviceIsTouchscreen !== null) {
            KeyboardUI.KeyboardManager.prototype._lastDeviceIsTouchscreen = this._originalLastDeviceIsTouchscreen;
            this._originalLastDeviceIsTouchscreen = null;
        }
    }
}

// [insert handwriting 3]

class Keyboard extends Dialog {
    static [GObject.signals] = {
        'drag-begin': {},
        'drag-end': {}
    };

    static {
        GObject.registerClass(this);
    }

    _init(settings, extensionObject) {
        this.settingsOpenFunction = extensionObject.openPrefs
        this.extensionObject = extensionObject;
        this.inputDevice = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this.settings = settings;
        this.customLayouts = extensionObject.customLayouts;
        let monitor = Main.layoutManager.monitors[currentMonitorId] ?? Main.layoutManager.primaryMonitor;
        super._init(Main.uiGroup, 'db-keyboard-content');
        this.box = new St.Widget({
            reactive: true,
            layout_manager: new Clutter.GridLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
            })
        });
        this.box.clear_actions();
        this.widthPercent = (monitor.width > monitor.height) ? settings.get_int("landscape-width-percent") / 100 : settings.get_int("portrait-width-percent") / 100;
        this.heightPercent = (monitor.width > monitor.height) ? settings.get_int("landscape-height-percent") / 100 : settings.get_int("portrait-height-percent") / 100;
        this.nonDragBlocker = new Clutter.Actor();
        this.suggestions = [];
        this.suggestionsVisible = false;
        this.suggestionBox = null;
        this.suggestionTimeout = null;
        this.lastSuggestionTap = 0;
        this.showSuggestions = settings.get_boolean("show-suggestions") && settings.get_boolean("show-drag-bar");
        this.buildUI();
        this.draggable = false;
        // [insert handwriting 4]
        this.add_child(this.box);
        this.close(true);
        this.box.set_name("osk-gjs")
        this.mod = [];
        this.modBtns = [];
        this.capsL = false;
        this.shift = false;
        this.alt = false;
        this.opened = false;
        this.openedFromButton = false;
        this.state = State.CLOSED;
        this.delta = [];
        this.monitorChecker = global.backend.get_monitor_manager().connect('monitors-changed', () => {
            if (Main.layoutManager.monitors.length > 0) {
                this.refresh();
            }
        });
        this._dragging = false;
        let side = null;
        switch (this.settings.get_int("default-snap")) {
            case 0:
            case 1:
            case 2:
                side = St.Side.TOP;
                break;
            case 3:
                side = St.Side.LEFT;
                break;
            case 5:
                side = St.Side.RIGHT;
                break;
            case 6:
            case 7:
            case 8:
                side = St.Side.BOTTOM;
                break;
        }
        this.edgeSide = side;
        this._swipeSequence = null;
        this.edgeStrip = new St.Widget({ reactive: true, visible: false });
        this.edgeStrip.connect("touch-event", (actor, event) => {
            this.modalEdgeSwipe(event);
            return Clutter.EVENT_STOP;
        });
        this.oldBottomDragAction = global.stage.get_action(EdgeDragAction == null ? 'OSK show bottom drag' : 'osk');
        if (this.oldBottomDragAction !== null && this.oldBottomDragAction instanceof Clutter.Action)
            global.stage.remove_action(this.oldBottomDragAction);
        if (side != null) {
            const mode = Shell.ActionMode.ALL & ~Shell.ActionMode.LOCK_SCREEN;
            let oskEdgeDragAction;
            if (EdgeDragAction != null) {
                oskEdgeDragAction = new EdgeDragAction.EdgeDragAction(side, mode);
                oskEdgeDragAction.connect('activated', () => {
                    this.open(true);
                    this.openedFromButton = true;
                    this.gestureInProgress = false;
                });
                oskEdgeDragAction.connect('gesture-cancel', () => {
                    if (this.gestureInProgress) {
                        this.close()
                    }
                    this.gestureInProgress = false;
                    return Clutter.EVENT_PROPAGATE;
                });
                oskEdgeDragAction.connect('progress', (_action, progress) => {
                    if (!this.gestureInProgress)
                        this.open(false)
                    this.setOpenState(Math.min(Math.max(0, (progress / (side % 2 == 0 ? this.box.height : this.box.width)) * 100), 100))
                    this.gestureInProgress = true;
                });
                if (!this.settings.get_boolean("disable-edge-swipe")) {
                    global.stage.add_action_full('osk', Clutter.EventPhase.CAPTURE, oskEdgeDragAction);
                }
                this.bottomDragAction = oskEdgeDragAction;
            } else {
                oskEdgeDragAction = new Shell.EdgeDragGesture({
                    name: 'GJS-OSK Edge Drag Action',
                    side
                })
                oskEdgeDragAction.connect('may-recognize', () => {
                    return Shell.ActionMode.ALL & ~Shell.ActionMode.LOCK_SCREEN & Main.actionMode;
                })
                oskEdgeDragAction.connect('end', () => {
                    this.open(true);
                    this.openedFromButton = true;
                    this.gestureInProgress = false;
                });
                oskEdgeDragAction.connect('cancel', () => {
                    if (this.gestureInProgress) {
                        this.close()
                    }
                    this.gestureInProgress = false;
                    return Clutter.EVENT_PROPAGATE;
                });
                oskEdgeDragAction.connect('progress', (_action, progress) => {
                    if (!this.gestureInProgress)
                        this.open(false)
                    this.setOpenState(Math.min(Math.max(0, (progress / (side % 2 == 0 ? this.box.height : this.box.width)) * 100), 100))
                    this.gestureInProgress = true;
                });
                if (!this.settings.get_boolean("disable-edge-swipe")) {
                    global.stage.add_action(oskEdgeDragAction);
                }
                this.bottomDragAction = oskEdgeDragAction;
            }
        } else {
            this.bottomDragAction = null;
        }
        if (major < 51) {
            this._oldMaybeHandleEvent = Main.keyboard.maybeHandleEvent
            Main.keyboard.maybeHandleEvent = (e) => {
                let ac = global.stage.get_event_actor(e)
                if (this.contains(ac)) {
                    ac.event(e, true);
                    ac.event(e, false);
                    return true;
                }
                return false
            }
        }
        if (this.showSuggestions) {
            this._oldResetSuggestions = Main.keyboard.resetSuggestions
            this._oldAddSuggestion = Main.keyboard.addSuggestion
            this._oldSetSuggestionsVisible = Main.keyboard.setSuggestionsVisible
            Main.keyboard.resetSuggestions = () => {
                this.suggestions = [];
                this.queueSuggestionRender();
            }
            Main.keyboard.addSuggestion = (text, callback) => {
                this.suggestions.push({ text, callback });
                this.queueSuggestionRender();
            }
            Main.keyboard.setSuggestionsVisible = (visible) => {
                this.suggestionsVisible = visible;
                this.queueSuggestionRender();
            }
            const managerVisible = Object.getOwnPropertyDescriptor(KeyboardUI.KeyboardManager.prototype, 'visible').get;
            Object.defineProperty(Main.keyboard, 'visible', {
                configurable: true,
                get: () => this.opened || managerVisible.call(Main.keyboard)
            })
        }
    }

    destroy() {
        if (major >= 48) {
            global.display.get_compositor().enable_unredirect()
        }
        if (major < 51) {
            Main.keyboard.maybeHandleEvent = this._oldMaybeHandleEvent
        }
        if (this.showSuggestions) {
            Main.keyboard.resetSuggestions = this._oldResetSuggestions
            Main.keyboard.addSuggestion = this._oldAddSuggestion
            Main.keyboard.setSuggestionsVisible = this._oldSetSuggestionsVisible
            delete Main.keyboard.visible;
        }
        if (this.inputDevice) {
            this.inputDevice = null;
        }
        if (this.suggestionTimeout !== null) {
            clearTimeout(this.suggestionTimeout);
            this.suggestionTimeout = null;
        }
        if (this.oldBottomDragAction !== null && this.oldBottomDragAction instanceof Clutter.Action && EdgeDragAction != null) {
            global.stage.remove_action_by_name('osk')
            global.stage.add_action_full('osk', Clutter.EventPhase.CAPTURE, this.oldBottomDragAction)
        }
        else if (this.oldBottomDragAction != null) {
            global.stage.remove_action_by_name('GJS-OSK Edge Drag Action')
            global.stage.add_action(this.oldBottomDragAction)
        }
        if (this.textboxChecker !== null) {
            clearInterval(this.textboxChecker);
            this.textboxChecker = null;
        }
        if (this.stateTimeout !== null) {
            clearTimeout(this.stateTimeout);
            this.stateTimeout = null;
        }
        if (this.keyTimeout !== null) {
            clearTimeout(this.keyTimeout);
            if (typeof this.keyTimeoutFunc === 'function') {
                this.keyTimeoutFunc();
            }
            this.keyTimeout = null;
            this.keyTimeoutFunc = null;
        }
        if (this.capsLockConnect && GObject.signal_handler_is_connected(this.keymap, this.capsLockConnect))
            this.keymap.disconnect(this.capsLockConnect);
        if (this.numLockConnect && GObject.signal_handler_is_connected(this.keymap, this.numLockConnect))
            this.keymap.disconnect(this.numLockConnect);
        global.backend.get_monitor_manager().disconnect(this.monitorChecker)
        super.destroy();
        if (this.edgeStrip != null) {
            this.edgeStrip.destroy();
            this.edgeStrip = null;
        }
        if (this.nonDragBlocker !== null) {
            Main.layoutManager.removeChrome(this.nonDragBlocker)
        }
    }

    updateEdgeStrip() {
        if (this.edgeStrip == null)
            return;
        if (this.edgeSide == null || this.settings.get_boolean("disable-edge-swipe") || (this._swipeSequence == null && (Main.modalCount == 0 || this.opened))) {
            this.edgeStrip.hide();
            return;
        }
        let monitor = Main.layoutManager.monitors[currentMonitorId] ?? Main.layoutManager.primaryMonitor;
        let thickness = 30;
        let horizontal = this.edgeSide % 2 == 0;
        this.edgeStrip.set_size(horizontal ? monitor.width : thickness, horizontal ? thickness : monitor.height);
        this.edgeStrip.set_position(
            this.edgeSide == 1 ? monitor.x + monitor.width - thickness : monitor.x,
            this.edgeSide == 2 ? monitor.y + monitor.height - thickness : monitor.y
        );
        let group = major >= 51 ? global.compositor.get_input_panel_group() : Main.uiGroup;
        if (this.edgeStrip.get_parent() !== group) {
            this.edgeStrip.get_parent()?.remove_child(this.edgeStrip);
            group.add_child(this.edgeStrip);
        }
        group.set_child_above_sibling(this.edgeStrip, null);
        this.edgeStrip.show();
    }

    modalEdgeSwipe(event) {
        let type = event.type();
        if (type < 9 || type > 12)
            return;
        let [x, y] = event.get_coords();
        let slot = event.get_event_sequence().get_slot();
        if (this._swipeSequence == null) {
            if (type == 9 && !this.opened && !this.gestureInProgress)
                this._swipeSequence = { slot, x, y };
            return;
        }
        if (this._swipeSequence.slot != slot)
            return;
        let progress = [y - this._swipeSequence.y, this._swipeSequence.x - x, this._swipeSequence.y - y, x - this._swipeSequence.x][this.edgeSide];
        if (type == 10) {
            if (progress > 0) {
                if (!this.gestureInProgress)
                    this.open(false)
                this.setOpenState(Math.min(Math.max(0, (progress / (this.edgeSide % 2 == 0 ? this.box.height : this.box.width)) * 100), 100))
                this.gestureInProgress = true;
            }
        } else {
            this._swipeSequence = null;
            if (type == 11 && progress >= 80) {
                this.open(true);
                this.openedFromButton = true;
            } else if (this.gestureInProgress) {
                this.close()
            }
            this.gestureInProgress = false;
        }
    }

    startDragging(event, delta) {
        if (this.draggable && !isEventInActor(this.suggestionBox, event)) {
            if (this._dragging)
                return Clutter.EVENT_PROPAGATE;
            this._dragging = true;
            this.box.set_opacity(255);
            this.box.ease({
                opacity: 200,
                duration: 100,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => { }
            });
            let sequence = event.get_event_sequence();
            this._grab = global.stage.grab(this);
            this._grabbedSequence = sequence;
            this.emit('drag-begin');
            let [absX, absY] = event.get_coords();
            this.snapMovement(absX - delta[0], absY - delta[1]);
            return Clutter.EVENT_STOP;
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
    }

    endDragging() {
        if (this.draggable) {
            if (this._dragging) {
                if (this._releaseId) {
                    this.disconnect(this._releaseId);
                    this._releaseId = 0;
                }
                if (this._grab) {
                    this._grab.dismiss();
                    this._grab = null;
                }

                this.box.set_opacity(200);
                this.box.ease({
                    opacity: 255,
                    duration: 100,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => { }
                });
                this._grabbedSequence = null;
                this._dragging = false;
                this.delta = [];
                this.emit('drag-end');
                this._dragging = false;
            }
            this.draggable = false;
            return Clutter.EVENT_STOP;
        } else {
            this.draggable = false;
            return Clutter.EVENT_STOP;
        }
    }

    motionEvent(event) {
        if (this.draggable) {
            let [absX, absY] = event.get_coords();
            this.snapMovement(absX - this.delta[0], absY - this.delta[1]);
            return Clutter.EVENT_STOP
        } else {
            return Clutter.EVENT_STOP
        }
    }

    snapMovement(xPos, yPos) {
        let monitor = Main.layoutManager.monitors[currentMonitorId] ?? Main.layoutManager.primaryMonitor
        if (xPos < monitor.x || yPos < monitor.y || xPos > monitor.x + monitor.width || yPos > monitor.y + monitor.height) {
            this.set_translation(xPos, yPos, 0);
            return;
        }
        xPos -= monitor.x;
        yPos -= monitor.y;
        let snap_px = this.settings.get_int("snap-spacing-px")
        if (Math.abs(xPos - ((monitor.width * .5) - ((this.width * .5)))) <= 50) {
            xPos = ((monitor.width * .5) - ((this.width * .5)));
        } else if (Math.abs(xPos - snap_px) <= 50) {
            xPos = snap_px;
        } else if (Math.abs(xPos - (monitor.width - this.width - snap_px)) <= 50) {
            xPos = monitor.width - this.width - snap_px
        }
        if (Math.abs(yPos - (monitor.height - this.height - snap_px)) <= 50) {
            yPos = monitor.height - this.height - snap_px;
        } else if (Math.abs(yPos - snap_px) <= 50) {
            yPos = snap_px;
        } else if (Math.abs(yPos - ((monitor.height * .5) - (this.height * .5))) <= 50) {
            yPos = (monitor.height * .5) - (this.height * .5);
        }
        this.set_translation(xPos + monitor.x, yPos + monitor.y, 0);
    }

    setOpenState(percent) {
        let monitor = Main.layoutManager.monitors[currentMonitorId] ?? Main.layoutManager.primaryMonitor;
        let posX = [this.settings.get_int("snap-spacing-px"), ((monitor.width * .5) - ((this.width * .5))), monitor.width - this.width - this.settings.get_int("snap-spacing-px")][(this.settings.get_int("default-snap") % 3)];
        let posY = [this.settings.get_int("snap-spacing-px"), ((monitor.height * .5) - ((this.height * .5))), monitor.height - this.height - this.settings.get_int("snap-spacing-px")][Math.floor((this.settings.get_int("default-snap") / 3))];
        let mX = [-this.box.width, 0, this.box.width][(this.settings.get_int("default-snap") % 3)];
        let mY = [-this.box.height, 0, this.box.height][Math.floor((this.settings.get_int("default-snap") / 3))]
        let [dx, dy] = [posX + mX * ((100 - percent) / 100) + monitor.x, posY + mY * ((100 - percent) / 100) + monitor.y]
        let op = 255 * (percent / 100);
        this.set_translation(dx, dy, 0)
        this.box.set_opacity(op)
    }

    placeOnTop() {
        let inputPanelGroup = major >= 51 ? global.compositor.get_input_panel_group() : Main.uiGroup;
        if (this.get_parent() !== inputPanelGroup) {
            this.get_parent().remove_child(this);
            inputPanelGroup.add_child(this);
        }
        this.get_parent().set_child_above_sibling(this, null);
    }

    open(noPrep = null, instant = null) {
        if (this.updateCapsLock) this.updateCapsLock()
        if (this.updateNumLock) this.updateNumLock()
        if (noPrep == null || !noPrep) {
            if (major >= 48) {
                global.display.get_compositor().disable_unredirect()
            }
            this.prevKeyFocus = global.stage.key_focus
            if (!this.inputDevice)
                this.inputDevice = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            this.state = State.OPENING
            setOskCompletion(this.showSuggestions && this.settings.get_boolean("typing-booster-on-osk"));
            this.show();
            this.placeOnTop();
        }
        if (noPrep == null || noPrep) {
            if (major >= 48) {
                global.display.get_compositor().disable_unredirect()
            }
            let monitor = Main.layoutManager.monitors[currentMonitorId] ?? Main.layoutManager.primaryMonitor;
            let posX = [this.settings.get_int("snap-spacing-px"), ((monitor.width * .5) - ((this.width * .5))), monitor.width - this.width - this.settings.get_int("snap-spacing-px")][(this.settings.get_int("default-snap") % 3)];
            let posY = [this.settings.get_int("snap-spacing-px"), ((monitor.height * .5) - ((this.height * .5))), monitor.height - this.height - this.settings.get_int("snap-spacing-px")][Math.floor((this.settings.get_int("default-snap") / 3))];
            if (noPrep == null) {
                let mX = [-this.box.width, 0, this.box.width][(this.settings.get_int("default-snap") % 3)];
                let mY = [-this.box.height, 0, this.box.height][Math.floor((this.settings.get_int("default-snap") / 3))]
                this.set_translation(posX + mX + monitor.x, posY + mY + monitor.y, 0)
            }
            this.box.ease({
                opacity: 255,
                duration: instant == null || !instant ? 100 : 0,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (this.stateTimeout !== null) {
                        clearTimeout(this.stateTimeout);
                        this.stateTimeout = null;
                    }
                    this.state = State.OPENED;
                }
            });
            this.ease({
                translation_x: posX + monitor.x,
                translation_y: posY + monitor.y,
                duration: instant == null || !instant ? 100 : 0,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD
            })
            if (!this.settings.get_boolean("enable-drag") && this.nonDragBlocker !== null) {
                Main.layoutManager.addChrome(this.nonDragBlocker, {
                    affectsStruts: true,
                    trackFullscreen: true,
                })
            }
            this.opened = true;
            this.placeOnTop();
            // [insert handwriting 5]
        }
    }

    close(instant = null) {
        this.prevKeyFocus = null;
        this.opened = false;
        setOskCompletion(false);
        let monitor = Main.layoutManager.monitors[currentMonitorId] ?? Main.layoutManager.primaryMonitor;
        let posX = [this.settings.get_int("snap-spacing-px"), ((monitor.width * .5) - ((this.width * .5))), monitor.width - this.width - this.settings.get_int("snap-spacing-px")][(this.settings.get_int("default-snap") % 3)];
        let posY = [this.settings.get_int("snap-spacing-px"), ((monitor.height * .5) - ((this.height * .5))), monitor.height - this.height - this.settings.get_int("snap-spacing-px")][Math.floor((this.settings.get_int("default-snap") / 3))];
        let mX = [-this.box.width, 0, this.box.width][(this.settings.get_int("default-snap") % 3)];
        let mY = [-this.box.height, 0, this.box.height][Math.floor((this.settings.get_int("default-snap") / 3))]
        this.state = State.CLOSING
        this.box.ease({
            opacity: 0,
            duration: instant == null || !instant ? 100 : 0,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this.hide();
                if (this.stateTimeout !== null) {
                    clearTimeout(this.stateTimeout);
                    this.stateTimeout = null;
                }
                this.state = State.CLOSED;
            },
        });
        this.ease({
            translation_x: posX + mX + monitor.x,
            translation_y: posY + mY + monitor.y,
            duration: instant == null || !instant ? 100 : 0,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD
        })
        if (!this.settings.get_boolean("enable-drag") && this.nonDragBlocker !== null) {
            Main.layoutManager.removeChrome(this.nonDragBlocker, {
                affectsStruts: true,
                trackFullscreen: true,
            })
        }
        this.openedFromButton = false;
        this.releaseAllKeys();
        // [insert handwrting 6]
    }

    vfunc_button_press_event() {
        this.delta = [Clutter.get_current_event().get_coords()[0] - this.translation_x, Clutter.get_current_event().get_coords()[1] - this.translation_y];
        this.startDragging(Clutter.get_current_event(), this.delta);
        return Clutter.EVENT_STOP;
    }

    vfunc_button_release_event() {
        if (this._dragging && !this._grabbedSequence) {
            return this.endDragging();
        }
        return Clutter.EVENT_STOP;
    }

    vfunc_motion_event() {
        let event = Clutter.get_current_event();
        if (this._dragging && !this._grabbedSequence) {
            this.motionEvent(event);
        }
        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_key_press_event() {
        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_key_release_event() {
        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_touch_event() {
        let event = Clutter.get_current_event();
        let sequence = event.get_event_sequence();

        if (!this._dragging && event.type() == Clutter.EventType.TOUCH_BEGIN) {
            this.delta = [event.get_coords()[0] - this.translation_x, event.get_coords()[1] - this.translation_y];
            this.startDragging(event, this.delta);
            return Clutter.EVENT_STOP;
        } else if (this._grabbedSequence && sequence.get_slot() === this._grabbedSequence.get_slot()) {
            if (event.type() == Clutter.EventType.TOUCH_UPDATE) {
                return this.motionEvent(event);
            } else if (event.type() == Clutter.EventType.TOUCH_END || event.type() == Clutter.EventType.TOUCH_CANCEL) {
                return this.endDragging();
            }
        }

        return (event.type() == Clutter.EventType.TOUCH_END || event.type() == Clutter.EventType.TOUCH_CANCEL)
            ? Clutter.EVENT_STOP
            : Clutter.EVENT_PROPAGATE;
    }

    attachSuggestionBox(handle, widthFraction = 1) {
        if (!this.showSuggestions)
            return;
        const container = new St.Widget({
            x_expand: true,
            y_expand: true,
            layout_manager: new Clutter.GridLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                column_homogeneous: true
            })
        });
        const columns = 20;
        const side = Math.round(((1 - widthFraction) / 2) * columns);
        this.suggestionBox = new St.BoxLayout({
            x_expand: true,
            y_expand: true,
            visible: false
        });
        if (side > 0) {
            container.layout_manager.attach(new St.Widget({ x_expand: true, y_expand: true }), 0, 0, side, 1)
            container.layout_manager.attach(new St.Widget({ x_expand: true, y_expand: true }), columns - side, 0, side, 1)
        }
        container.layout_manager.attach(this.suggestionBox, side, 0, columns - 2 * side, 1)
        this.suggestionStyle = this.lightOrDark() ? "inverted" : "regular";
        handle.set_child(container);
        this.renderSuggestions();
    }

    queueSuggestionRender() {
        if (this.suggestionTimeout !== null)
            return;
        this.suggestionTimeout = setTimeout(() => {
            this.suggestionTimeout = null;
            this.renderSuggestions();
        }, 0);
    }

    renderSuggestions() {
        if (this.suggestionBox === null)
            return;
        this.suggestionBox.destroy_all_children();
        const show = this.suggestionsVisible && this.suggestions.length > 0;
        this.suggestionBox.visible = show;
        if (!show)
            return;
        this.suggestions.forEach(({ text, callback }) => {
            const btn = new St.Button({
                x_expand: true,
                y_expand: true
            })
            const label = new St.Label({
                text: text,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER
            })
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            btn.set_child(label);
            btn.clear_actions();
            btn.add_style_class_name("key")
            btn.add_style_class_name("suggestion")
            btn.add_style_class_name(this.suggestionStyle)
            btn.set_style("font-size: " + this.settings.get_int("font-size-px") + "px; border-radius: " + (this.settings.get_boolean("round-key-corners") ? (this.settings.get_int("border-spacing-px") + 5) + "px" : "0") + "; font-weight: " + (this.settings.get_boolean("font-bold") ? "bold" : "normal") + "; border: " + this.settings.get_int("border-spacing-px") + "px solid transparent;");
            const select = () => {
                const now = GLib.get_monotonic_time();
                if (now - this.lastSuggestionTap < 200000)
                    return;
                this.lastSuggestionTap = now;
                callback();
            }
            let pressed = false;
            const startPress = () => {
                pressed = true;
                btn.add_style_pseudo_class("pressed");
            };
            const endPress = (trigger) => {
                if (!pressed)
                    return;
                pressed = false;
                btn.remove_style_pseudo_class("pressed");
                if (trigger)
                    select();
            };
            btn.connect("leave-event", () => {
                endPress(false);
                return Clutter.EVENT_PROPAGATE;
            });
            btn.connect("button-press-event", () => {
                startPress();
                return Clutter.EVENT_STOP;
            });
            btn.connect("button-release-event", () => {
                endPress(true);
                return Clutter.EVENT_STOP;
            });
            btn.connect("touch-event", (_actor, event) => {
                const type = event.type();
                if (type == Clutter.EventType.TOUCH_BEGIN) {
                    startPress();
                    return Clutter.EVENT_STOP;
                } else if (type == Clutter.EventType.TOUCH_END) {
                    endPress(true);
                    return Clutter.EVENT_STOP;
                } else if (type == Clutter.EventType.TOUCH_CANCEL) {
                    endPress(false);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
            this.suggestionBox.add_child(btn);
        })
    }

    _connectControlButton(btn, action) {
        btn.clear_actions();
        btn.connect("button-press-event", () => {
            action();
            return Clutter.EVENT_STOP;
        });
        btn.connect("button-release-event", () => Clutter.EVENT_STOP);
        btn.connect("touch-event", (_actor, event) => {
            const type = event.type();
            if (type == Clutter.EventType.TOUCH_BEGIN) {
                action();
                return Clutter.EVENT_STOP;
            }
            if (type == Clutter.EventType.TOUCH_END || type == Clutter.EventType.TOUCH_CANCEL)
                return Clutter.EVENT_STOP;
            return Clutter.EVENT_PROPAGATE;
        });
    }

    buildUI() {
        this.box.set_opacity(0);
        this.keys = [];
        let monitor = Main.layoutManager.monitors[currentMonitorId] ?? Main.layoutManager.primaryMonitor
        let layoutIdx = (monitor.width > monitor.height) ? this.settings.get_int("layout-landscape") : this.settings.get_int("layout-portrait")
        let currentLayout;
        let numBuiltIn = Object.keys(layouts).length;
        if (layoutIdx < numBuiltIn) {
            let layoutName = Object.keys(layouts)[layoutIdx];
            currentLayout = layouts[layoutName];
        } else {
            let customIdx = layoutIdx - numBuiltIn;
            if (customIdx < this.customLayouts.length) {
                try {
                    currentLayout = JSON.parse(this.customLayouts[customIdx]);
                } catch (e) {
                    this.extensionObject.fail(`Failed to parse custom layout ${customIdx + 1}: ${e.message}`);
                    currentLayout = layouts[Object.keys(layouts)[0]];
                }
            } else {
                currentLayout = layouts[Object.keys(layouts)[0]];
            }
        }
        this.box.width = Math.round((monitor.width - this.settings.get_int("snap-spacing-px") * 2) * (currentLayout[currentLayout.length - 1].split ? 1 : this.widthPercent))
        this.box.height = Math.round((monitor.height - this.settings.get_int("snap-spacing-px") * 2) * this.heightPercent)

        if (!this.settings.get_boolean("enable-drag")) {
            this.nonDragBlocker = new Clutter.Actor();
            switch (this.settings.get_int("default-snap")) {
                case 0:
                case 1:
                case 2:
                    this.nonDragBlocker.x = monitor.x;
                    this.nonDragBlocker.y = monitor.y;
                    this.nonDragBlocker.width = monitor.width;
                    this.nonDragBlocker.height = this.box.height + 2 * this.settings.get_int("snap-spacing-px");
                    break;
                case 3:
                    this.nonDragBlocker.x = monitor.x;
                    this.nonDragBlocker.y = monitor.y;
                    this.nonDragBlocker.width = this.box.width + 2 * this.settings.get_int("snap-spacing-px");
                    this.nonDragBlocker.height = monitor.height;
                    break;
                case 5:
                    this.nonDragBlocker.x = monitor.x + monitor.width - (this.box.width + 2 * this.settings.get_int("snap-spacing-px"));
                    this.nonDragBlocker.y = monitor.y;
                    this.nonDragBlocker.width = this.box.width + 2 * this.settings.get_int("snap-spacing-px");
                    this.nonDragBlocker.height = monitor.height;
                    break;
                case 6:
                case 7:
                case 8:
                    this.nonDragBlocker.x = monitor.x;
                    this.nonDragBlocker.y = monitor.y + monitor.height - (this.box.height + 2 * this.settings.get_int("snap-spacing-px"));
                    this.nonDragBlocker.width = monitor.width;
                    this.nonDragBlocker.height = this.box.height + 2 * this.settings.get_int("snap-spacing-px");
                    break;
            }
            if (this.settings.get_int("default-snap") == 4) {
                this.nonDragBlocker.destroy();
                this.nonDragBlocker = null;
            }
        } else {
            this.nonDragBlocker.destroy();
            this.nonDragBlocker = null;
        }

        const grid = this.box.layout_manager
        grid.set_row_homogeneous(true)
        grid.set_column_homogeneous(!currentLayout[currentLayout.length - 1].split)

        let gridLeft;
        let gridRight;
        let currentGrid = grid;
        let left;
        let right;
        let topBtnWidth;

        if (currentLayout[currentLayout.length - 1].split) {
            this.box.reactive = false;
            left = new St.Widget({
                reactive: true,
                layout_manager: new Clutter.GridLayout({
                    orientation: Clutter.Orientation.HORIZONTAL,
                    row_homogeneous: true,
                    column_homogeneous: true
                }),
                width: Math.round((monitor.width - this.settings.get_int("snap-spacing-px") * 2) * this.widthPercent) / 2
            })
            gridLeft = left.layout_manager;
            let middle = new St.Widget({
                reactive: false,
                width: this.box.width * (1 - this.widthPercent) - 10 + this.settings.get_int("border-spacing-px")
            });
            right = new St.Widget({
                reactive: true,
                layout_manager: new Clutter.GridLayout({
                    orientation: Clutter.Orientation.HORIZONTAL,
                    row_homogeneous: true,
                    column_homogeneous: true
                }),
                width: Math.round((monitor.width - this.settings.get_int("snap-spacing-px") * 2) * this.widthPercent) / 2
            })
            gridRight = right.layout_manager;
            this.box.add_child(left)
            this.box.add_child(middle)
            this.box.add_child(right)
        }

        this.shiftButtons = [];
        // [insert handwriting 7]

        let width = 0;
        for (const c of currentLayout[0]) {
            width += (("width" in c) ? c.width : 1)
        }
        const showDragBar = this.settings.get_boolean("show-drag-bar");
        const rowOffset = showDragBar ? 5 : 0;
        const firstHeight = showDragBar ? 3 : 4;
        let rowSize;
        let halfSize;
        let r = 0;
        let c;
        const doAddKey = (keydef) => {
            const i = ("key" in keydef) ? keycodes[keydef.key] : ("split" in keydef) ? "split" : "empty space";
            if (i != null && typeof i !== 'string') {
                if (i.layers.default == null) {
                    for (var key of Object.keys(i.layers)) {
                        i.layers[key] = i.layers["_" + key]
                    }
                }
                let params = {
                    x_expand: true,
                    y_expand: true
                }

                let iconKeys = ["left", "up", "right", "down", "space"]
                if (this.settings.get_boolean("show-icons")) {
                    iconKeys = ["left", "up", "right", "down", "backspace", "tab", "capslock", "shift", "enter", "ctrl", "super", "alt", "space", "menu"]
                }
                // [insert handwriting 8]
                if (iconKeys.some(j => { return i.layers.default.toLowerCase() == j })) {
                    params.style_class = i.layers.default.toLowerCase() + "_btn"
                    for (var key of Object.keys(i.layers)) {
                        i.layers["_" + key] = i.layers[key]
                        i.layers[key] = null
                    }
                } else {
                    params.label = i.layers.default
                }
                i.isMod = false
                if ([42, 54, 29, 125, 126, 56, 100, 97, 58, 69].some(j => { return i.code == j })) {
                    i.isMod = true;
                }
                const keyBtn = new St.Button(params)
                keyBtn.add_style_class_name('key')
                keyBtn.char = i
                if (i.code == 58) {
                    this.keymap = global.stage.context.get_backend().get_default_seat().get_keymap()
                    this.capsLockConnect = this.keymap.connect("state-changed", (a, e) => {
                        this.setCapsLock(keyBtn, this.keymap.get_caps_lock_state())
                    })
                    this.updateCapsLock = () => this.setCapsLock(keyBtn, this.keymap.get_caps_lock_state())
                } else if (i.code == 69) {
                    this.keymap = global.stage.context.get_backend().get_default_seat().get_keymap()
                    this.numLockConnect = this.keymap.connect("state-changed", (a, e) => {
                        this.setNumLock(keyBtn, this.keymap.get_num_lock_state())
                    })
                    this.updateNumLock = () => this.setNumLock(keyBtn, this.keymap.get_num_lock_state())
                } else if (i.code == 42 || i.code == 54) {
                    this.shiftButtons.push(keyBtn)
                }
                currentGrid.attach(keyBtn, c, rowOffset + r, (("width" in keydef) ? keydef.width : 1) * 2, r == 0 ? firstHeight : (("height" in keydef) ? keydef.height : 1) * 4)
                keyBtn.visible = true
                c += (("width" in keydef) ? keydef.width : 1) * 2
                this.keys.push(keyBtn)
                // [insert handwriting 9]
            } else if (i == "empty space") {
                c += (("width" in keydef) ? keydef.width : 1) * 2
            } else if (i == "split") {
                currentGrid = gridRight
                const size = c
                if (!halfSize) halfSize = size
            }
        }

        for (const kRow of currentLayout.slice(0, -1)) {
            c = 0;
            if (currentLayout[currentLayout.length - 1].split) {
                currentGrid = gridLeft;
            }
            for (const keydef of kRow) {
                if (keydef instanceof Array) {
                    keydef.forEach(i => { doAddKey(i); r += 2; c -= (("width" in i) ? i.width : 1) * 2 });
                    c += (("width" in keydef[0]) ? keydef[0].width : 1) * 2;
                    r -= 4;
                } else {
                    doAddKey(keydef)
                }
            }
            if (!topBtnWidth) topBtnWidth = ((("width" in kRow[kRow.length - 1]) && ("key" in kRow[kRow.length - 1])) ? kRow[kRow.length - 1].width : 1)
            const size = c;
            if (!rowSize) rowSize = size;
            r += r == 0 ? firstHeight : 4
        }

        if (left != null) {
            this.set_reactive(false)
            left.add_style_class_name("boxLay");
            right.add_style_class_name("boxLay");
            if (this.settings.get_boolean("system-accent-col") && major >= 47) {
                if (this.settings.scheme == "-dark") {
                    left.set_style("background-color: st-darken(-st-accent-color, 30%); padding: " + this.settings.get_int("outer-spacing-px") + "px;")
                    right.set_style("background-color: st-darken(-st-accent-color, 30%); padding: " + this.settings.get_int("outer-spacing-px") + "px;")
                } else {
                    left.set_style("background-color: st-lighten(-st-accent-color, 10%); padding: " + this.settings.get_int("outer-spacing-px") + "px;")
                    right.set_style("background-color: st-lighten(-st-accent-color, 10%); padding: " + this.settings.get_int("outer-spacing-px") + "px;")
                }
            } else {
                left.set_style("background-color: rgba(" + this.settings.get_double("background-r" + this.settings.scheme) + "," + this.settings.get_double("background-g" + this.settings.scheme) + "," + this.settings.get_double("background-b" + this.settings.scheme) + ", " + this.settings.get_double("background-a" + this.settings.scheme) + "); padding: " + this.settings.get_int("outer-spacing-px") + "px;")
                right.set_style("background-color: rgba(" + this.settings.get_double("background-r" + this.settings.scheme) + "," + this.settings.get_double("background-g" + this.settings.scheme) + "," + this.settings.get_double("background-b" + this.settings.scheme) + ", " + this.settings.get_double("background-a" + this.settings.scheme) + "); padding: " + this.settings.get_int("outer-spacing-px") + "px;")
            }
            if (this.lightOrDark()) {
                left.add_style_class_name("inverted");
                right.add_style_class_name("inverted");
            } else {
                left.add_style_class_name("regular");
                right.add_style_class_name("regular");
            }

            if (showDragBar) {
                let mvBtnStartLeft = 2 * topBtnWidth
                let mvBtnEndRight = 2 * topBtnWidth

                if (currentLayout[currentLayout.length - 1].settings) {
                    const settingsBtn = new St.Button({
                        x_expand: true,
                        y_expand: true
                    })
                    settingsBtn.add_style_class_name("settings_btn")
                    settingsBtn.add_style_class_name("key")
                    this._connectControlButton(settingsBtn, () => this.settingsOpenFunction());
                    this.keys.push(settingsBtn)
                    gridLeft.attach(settingsBtn, 0, 0, 2 * topBtnWidth, 3)
                } else {
                    mvBtnStartLeft = 0
                }

                if (currentLayout[currentLayout.length - 1].close) {
                    const closeBtn = new St.Button({
                        x_expand: true,
                        y_expand: true
                    })
                    closeBtn.add_style_class_name("close_btn")
                    closeBtn.add_style_class_name("key")
                    this._connectControlButton(closeBtn, () => {
                        this.extensionObject._closeKeyboard();
                    });
                    gridRight.attach(closeBtn, (rowSize - 2 * topBtnWidth), 0, 2 * topBtnWidth, 3)
                    this.keys.push(closeBtn)
                } else {
                    mvBtnEndRight = 0
                }

                let moveHandleLeft = new St.Button({
                    x_expand: true,
                    y_expand: true
                })
                moveHandleLeft.clear_actions()
                moveHandleLeft.add_style_class_name("moveHandle")
                moveHandleLeft.set_style("font-size: " + this.settings.get_int("font-size-px") + "px; border-radius: " + (this.settings.get_boolean("round-key-corners") ? "5px" : "0") + "; background-size: " + this.settings.get_int("font-size-px") + "px; font-weight: " + (this.settings.get_boolean("font-bold") ? "bold" : "normal") + "; border: " + this.settings.get_int("border-spacing-px") + "px solid transparent;");
                if (this.lightOrDark()) {
                    moveHandleLeft.add_style_class_name("inverted");
                } else {
                    moveHandleLeft.add_style_class_name("regular");
                }

                moveHandleLeft.connect("event", (actor, event) => {
                    if (isEventInActor(this.suggestionBox, event))
                        return Clutter.EVENT_PROPAGATE;
                    if (event.type() == Clutter.EventType.BUTTON_PRESS || event.type() == Clutter.EventType.TOUCH_BEGIN) {
                        this.draggable = this.settings.get_boolean("enable-drag");
                    }
                    this.event(event, false)
                })
                this.attachSuggestionBox(moveHandleLeft)
                gridLeft.attach(moveHandleLeft, mvBtnStartLeft, 0, (halfSize - mvBtnStartLeft), 3)

                let moveHandleRight = new St.Button({
                    x_expand: true,
                    y_expand: true
                })
                moveHandleRight.clear_actions()
                moveHandleRight.add_style_class_name("moveHandle")
                moveHandleRight.set_style("font-size: " + this.settings.get_int("font-size-px") + "px; border-radius: " + (this.settings.get_boolean("round-key-corners") ? "5px" : "0") + "; background-size: " + this.settings.get_int("font-size-px") + "px; font-weight: " + (this.settings.get_boolean("font-bold") ? "bold" : "normal") + "; border: " + this.settings.get_int("border-spacing-px") + "px solid transparent;");
                if (this.lightOrDark()) {
                    moveHandleRight.add_style_class_name("inverted");
                } else {
                    moveHandleRight.add_style_class_name("regular");
                }

                moveHandleRight.connect("event", (actor, event) => {
                    if (isEventInActor(this.suggestionBox, event))
                        return Clutter.EVENT_PROPAGATE;
                    if (event.type() == Clutter.EventType.BUTTON_PRESS || event.type() == Clutter.EventType.TOUCH_BEGIN) {
                        this.draggable = this.settings.get_boolean("enable-drag");
                    }
                    this.event(event, false)
                })
                gridRight.attach(moveHandleRight, halfSize, 0, (rowSize - halfSize - mvBtnEndRight), 3)
                gridLeft.attach(new St.Widget({ x_expand: true, y_expand: true }), 0, 3, halfSize, 1)
                gridRight.attach(new St.Widget({ x_expand: true, y_expand: true }), halfSize, 3, (rowSize - halfSize), 1)
            }
        } else {
            this.box.add_style_class_name("boxLay");
            if (this.settings.get_boolean("system-accent-col") && major >= 47) {
                if (this.settings.scheme == "-dark") {
                    this.box.set_style("background-color: st-darken(-st-accent-color, 30%); padding: " + this.settings.get_int("outer-spacing-px") + "px;")
                } else {
                    this.box.set_style("background-color: st-lighten(-st-accent-color, 10%); padding: " + this.settings.get_int("outer-spacing-px") + "px;")
                }
            } else {
                this.box.set_style("background-color: rgba(" + this.settings.get_double("background-r" + this.settings.scheme) + "," + this.settings.get_double("background-g" + this.settings.scheme) + "," + this.settings.get_double("background-b" + this.settings.scheme) + ", " + this.settings.get_double("background-a" + this.settings.scheme) + "); padding: " + this.settings.get_int("outer-spacing-px") + "px;")
            }
            if (this.lightOrDark()) {
                this.box.add_style_class_name("inverted");
            } else {
                this.box.add_style_class_name("regular");
            }

            if (showDragBar) {
                let mvBtnStartLeft = 2 * topBtnWidth
                let mvBtnEndRight = 2 * topBtnWidth

                if (currentLayout[currentLayout.length - 1].settings) {
                    const settingsBtn = new St.Button({
                        x_expand: true,
                        y_expand: true
                    })
                    settingsBtn.add_style_class_name("settings_btn")
                    settingsBtn.add_style_class_name("key")
                    this._connectControlButton(settingsBtn, () => this.settingsOpenFunction());
                    this.keys.push(settingsBtn)
                    grid.attach(settingsBtn, 0, 0, 2 * topBtnWidth, 3)
                } else {
                    mvBtnStartLeft = 0
                }
                if (currentLayout[currentLayout.length - 1].close) {
                    const closeBtn = new St.Button({
                        x_expand: true,
                        y_expand: true
                    })
                    closeBtn.add_style_class_name("close_btn")
                    closeBtn.add_style_class_name("key")
                    this._connectControlButton(closeBtn, () => {
                        this.extensionObject._closeKeyboard();
                    });
                    grid.attach(closeBtn, (rowSize - 2 * topBtnWidth), 0, 2 * topBtnWidth, 3)
                    this.keys.push(closeBtn)
                } else {
                    mvBtnEndRight = 0;
                }

                // [insert handwriting 10]

                let moveHandle = new St.Button({
                    x_expand: true,
                    y_expand: true
                })
                moveHandle.clear_actions();
                moveHandle.add_style_class_name("moveHandle")
                moveHandle.set_style("font-size: " + this.settings.get_int("font-size-px") + "px; border-radius: " + (this.settings.get_boolean("round-key-corners") ? "5px" : "0") + "; background-size: " + this.settings.get_int("font-size-px") + "px; font-weight: " + (this.settings.get_boolean("font-bold") ? "bold" : "normal") + "; border: " + this.settings.get_int("border-spacing-px") + "px solid transparent;");
                if (this.lightOrDark()) {
                    moveHandle.add_style_class_name("inverted");
                } else {
                    moveHandle.add_style_class_name("regular");
                }

                moveHandle.connect("event", (actor, event) => {
                    if (isEventInActor(this.suggestionBox, event))
                        return Clutter.EVENT_PROPAGATE;
                    if (event.type() == Clutter.EventType.BUTTON_PRESS || event.type() == Clutter.EventType.TOUCH_BEGIN) {
                        this.draggable = this.settings.get_boolean("enable-drag");
                    }
                    this.event(event, false)
                })
                this.attachSuggestionBox(moveHandle, 0.7)
                grid.attach(moveHandle, mvBtnStartLeft, 0, (rowSize - mvBtnStartLeft - mvBtnEndRight), 3) // [insert handwriting 11]
                grid.attach(new St.Widget({ x_expand: true, y_expand: true }), 0, 3, rowSize, 1)
            }
        }

        this.keys.forEach(item => {
            item.set_style("font-size: " + this.settings.get_int("font-size-px") + "px; border-radius: " + (this.settings.get_boolean("round-key-corners") ? (this.settings.get_int("border-spacing-px") + 5) + "px" : "0") + "; background-size: " + this.settings.get_int("font-size-px") + "px; font-weight: " + (this.settings.get_boolean("font-bold") ? "bold" : "normal") + "; border: " + this.settings.get_int("border-spacing-px") + "px solid transparent;");
            if (this.lightOrDark()) {
                item.add_style_class_name("inverted");
            } else {
                item.add_style_class_name("regular");
            }
            item.set_pivot_point(0.5, 0.5)
            item.connect("destroy", () => {
                if (item.button_pressed !== null) {
                    clearTimeout(item.button_pressed)
                    item.button_pressed = null
                }
                if (item.button_repeat !== null) {
                    clearInterval(item.button_repeat)
                    item.button_repeat = null
                }
                if (item.tap_pressed !== null) {
                    clearTimeout(item.tap_pressed)
                    item.tap_pressed = null
                }
                if (item.tap_repeat !== null) {
                    clearInterval(item.tap_repeat)
                    item.tap_repeat = null
                }
            })
            let pressEv = (evType) => {
                if (item.get_parent() === this.box)
                    this.box.set_child_at_index(item, this.box.get_children().length - 1);
                item.space_motion_handler = null
                item.key_pressed = true;
                item.set_scale(1.2, 1.2)
                item.add_style_pseudo_class("pressed")
                let player = global.display.get_sound_player();
                if (this.settings.get_boolean("play-sound")) {
                    if (this.settings.get_string("sound-file") != "") {
                        const sound_file = Gio.File.new_for_path(this.settings.get_string("sound-file"))
                        player.play_from_file(sound_file, "tap", null)
                    } else {
                        player.play_from_theme("dialog-information", "tap", null)
                    }
                }
                if ((this.settings.get_boolean('enable-key-repeat') && item.char != null) ||
                    ["delete_btn", "backspace_btn", "up_btn", "down_btn", "left_btn", "right_btn"].some(e => item.has_style_class_name(e))) {
                    item.button_pressed = setTimeout(() => {
                        const oldModBtns = this.modBtns
                        item.button_repeat = setInterval(() => {
                            item.key_pressed = false;
                            if (this.settings.get_boolean("play-sound")) {
                                if (this.settings.get_string("sound-file") != "") {
                                    const sound_file = Gio.File.new_for_path(this.settings.get_string("sound-file"))
                                    player.play_from_file(sound_file, "tap", null)
                                } else {
                                    player.play_from_theme("dialog-information", "tap", null)
                                }
                            }
                            this.decideMod(item.char)

                            for (var i of oldModBtns) {
                                this.decideMod(i.char, i)
                            }
                        }, this.settings.get_int("key-repeat-rate"));
                    }, 750);
                } else if (item.has_style_class_name("space_btn")) {
                    item.button_pressed = setTimeout(() => {
                        let lastPos = (item.get_transformed_position()[0] + item.get_transformed_size()[0] / 2)
                        if (evType == "mouse") {
                            item.space_motion_handler = item.connect("motion_event", (actor, event) => {
                                let absX = event.get_coords()[0];
                                if (Math.abs(absX - lastPos) > 20) {
                                    if (absX > lastPos) {
                                        this.sendKey([106])
                                    } else {
                                        this.sendKey([105])
                                    }
                                    lastPos = absX
                                }
                            })
                        } else {
                            item.space_motion_handler = item.connect("touch_event", (actor, event) => {
                                if (event.type() == Clutter.EventType.TOUCH_UPDATE) {
                                    let absX = event.get_coords()[0];
                                    if (Math.abs(absX - lastPos) > 20) {
                                        if (absX > lastPos) {
                                            this.sendKey([106])
                                        } else {
                                            this.sendKey([105])
                                        }
                                        lastPos = absX
                                    }
                                }
                            })
                        }
                    }, 750)
                } else {
                    item.key_pressed = true;
                    item.button_pressed = setTimeout(() => {
                        releaseEv()
                    }, 1000);
                }
            }
            let releaseEv = () => {
                item.remove_style_pseudo_class("pressed")
                item.ease({
                    scale_x: 1,
                    scale_y: 1,
                    duration: 100,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => { item.set_scale(1, 1); }
                })
                if (item.button_pressed !== null) {
                    clearTimeout(item.button_pressed)
                    item.button_pressed = null
                }
                if (item.button_repeat !== null) {
                    clearInterval(item.button_repeat)
                    item.button_repeat = null
                }
                if (item.space_motion_handler !== null) {
                    item.disconnect(item.space_motion_handler)
                    item.space_motion_handler = null;
                } else if (item.key_pressed) {
                    try {
                        if (!item.char.isMod) {
                            this.decideMod(item.char)
                        } else {
                            const modButton = item;
                            this.decideMod(item.char, modButton)
                        }
                    } catch { }
                }
                item.key_pressed = false;
            }
            item.clear_actions();
            item.connect("button-press-event", () => {
                pressEv("mouse");
                return Clutter.EVENT_STOP;
            });
            item.connect("button-release-event", () => {
                releaseEv();
                return Clutter.EVENT_STOP;
            });
            item.connect("touch-event", (_actor, event) => {
                const type = event.type();
                if (type == Clutter.EventType.TOUCH_BEGIN) {
                    pressEv("touch");
                    return Clutter.EVENT_STOP;
                } else if (type == Clutter.EventType.TOUCH_END || type == Clutter.EventType.TOUCH_CANCEL) {
                    releaseEv();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
        });
    }

    lightOrDark() {
        let r, g, b;
        if (this.settings.get_boolean("system-accent-col")) {
            return this.settings.scheme != "-dark"
        } else {
            r = this.settings.get_double("background-r" + this.settings.scheme);
            g = this.settings.get_double("background-g" + this.settings.scheme);
            b = this.settings.get_double("background-b" + this.settings.scheme);
        }
        var hsp;
        hsp = Math.sqrt(
            0.299 * (r * r) +
            0.587 * (g * g) +
            0.114 * (b * b)
        );
        return hsp > 127.5
    }
    releaseAllKeys() {
        this.keys.forEach(item => {
            item.key_pressed = false;
            if (item.button_pressed !== null) {
                clearTimeout(item.button_pressed)
                item.button_pressed = null
            }
            if (item.button_repeat !== null) {
                clearInterval(item.button_repeat)
                item.button_repeat = null
            }
            if (item.space_motion_handler !== null && GObject.signal_handler_is_connected(item, item.space_motion_handler)) {
                item.disconnect(item.space_motion_handler)
                item.space_motion_handler = null;
            }
        })
    }
    sendKey(keys) {
        try {
            if (this.keyInProgress) {
                return;
            }
            this.keyInProgress = true;
            let event_time = Clutter.get_current_event_time() * 1000;
            for (var i = 0; i < keys.length; i++) {
                this.inputDevice.notify_key(event_time, keys[i], Clutter.KeyState.PRESSED);
            }
            if (this.keyTimeout !== null) {
                clearTimeout(this.keyTimeout);
                if (typeof this.keyTimeoutFunc === 'function') {
                    this.keyTimeoutFunc();
                }
                this.keyTimeout = null;
                this.keyTimeoutFunc = null;
            }
            this.keyTimeoutFunc = () => {
                const currKeys = keys
                this.keyTimeout = null;
                this.keyTimeoutFunc = null;
                for (var j = currKeys.length - 1; j >= 0; j--) {
                    this.inputDevice.notify_key(event_time, currKeys[j], Clutter.KeyState.RELEASED);
                }
                this.keyInProgress = false;
            }
            this.keyTimeout = setTimeout(this.keyTimeoutFunc, 5);
        } catch (err) {
            this.keyInProgress = false;
            throw new Error("GJS-OSK: An unknown error occured. Please report this bug to the Issues page (https://github.com/Vishram1123/gjs-osk/issues):\n\n" + err + "\n\nKeys Pressed: " + keys);
        }
    }

    decideMod(i, mBtn) {
        if (!i || ([29, 56, 97, 125, 126, 100, 42, 54, 58, 69].includes(i.code) && (!mBtn || !mBtn.char))) return;
        if (i.code == 29 || i.code == 56 || i.code == 97 || i.code == 125 || i.code == 126) {
            this.setNormMod(mBtn);
        } else if (i.code == 100) {
            this.setAlt(mBtn);
        } else if (i.code == 42 || i.code == 54) {
            this.setShift(mBtn);
        } else if (i.code == 58 || i.code == 69) {
            this.sendKey([mBtn.char.code]);
        } else {
            this.mod.push(i.code);
            this.sendKey(this.mod);
            this.mod = [];
            this.modBtns.forEach(button => {
                button.remove_style_class_name("selected");
            });
            this.shiftButtons.forEach(i => { i.remove_style_class_name("selected") })
            this.resetAllMod();
            this.modBtns = [];
        }
    }

    setCapsLock(button, state) {
        if (state) {
            button.add_style_class_name("selected");
            this.capsL = true;
        } else {
            button.remove_style_class_name("selected");
            this.capsL = false;
        }
        this.updateKeyLabels();
    }

    setNumLock(button, state) {
        if (state) {
            button.add_style_class_name("selected");
            this.numsL = true;
        } else {
            button.remove_style_class_name("selected");
            this.numsL = false;
        }
        this.updateKeyLabels();
    }

    setAlt(button) {
        this.alt = !this.alt;
        this.updateKeyLabels();
        if (!this.alt) {
            this.sendKey([button.char.code]);
        }
        this.setNormMod(button);
    }

    setShift(button) {
        this.shift = !this.shift;
        this.updateKeyLabels();
        if (!this.shift) {
            this.sendKey([button.char.code]);
            this.shiftButtons.forEach(i => { i.remove_style_class_name("selected") })
        } else {
            this.shiftButtons.forEach(i => { i.add_style_class_name("selected") })
        }
        this.setNormMod(button);
    }

    updateKeyLabels() {
        this.keys.forEach(key => {
            if (key.char != undefined) {
                let layer = (this.alt ? 'alt' : '') + (this.shift ? 'shift' : '') + (this.numsL ? 'num' : '') + (this.capsL ? 'caps' : '') + (this.numsL || this.capsL ? 'lock' : '')
                if (layer == '') layer = 'default'
                key.label = key.char.layers[layer] ?? key.char.layers['default'];
            }
        });
    }


    setNormMod(button) {
        if (this.mod.includes(button.char.code)) {
            this.mod.splice(this.mod.indexOf(button.char.code), 1);
            if (!(button.char.code == 42) && !(button.char.code == 54))
                button.remove_style_class_name("selected");
            const btnIdx = this.modBtns.indexOf(button);
            if (btnIdx >= 0)
                this.modBtns.splice(btnIdx, 1);
            this.inputDevice.notify_key(Clutter.get_current_event_time() * 1000, button.char.code, Clutter.KeyState.RELEASED);
            this.sendKey([button.char.code])
        } else {
            if (!(button.char.code == 42) && !(button.char.code == 54))
                button.add_style_class_name("selected");
            this.mod.push(button.char.code);
            this.modBtns.push(button);
            this.inputDevice.notify_key(Clutter.get_current_event_time() * 1000, button.char.code, Clutter.KeyState.PRESSED);
        }
    }

    resetAllMod() {
        this.shift = false;
        this.alt = false;
        this.updateKeyLabels()
    }
}
