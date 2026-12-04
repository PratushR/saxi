#!/usr/bin/env python3
"""Saxi watcher: automatic time tracking for this computer, the way Rize does it. Python 3.8+, stdlib only.
Windows, macOS (as the built app: it needs the small helper in desktop/mac/eye.swift) and Linux on X11.

Every 5 s it notes which program is in front and its window title. No keystrokes, nothing at all from programs in
~/.saxi/ignore.txt (password managers by default). No keyboard or mouse for 3 minutes counts as away from that moment
on (60 minutes while a call or a video is in front). About once a minute it sends what it saw to Saxi (/api/activity),
which files each stretch of work into a time session once you take a break. Offline, it keeps what it saw
(~/.saxi/outbox.json) and sends it later.

Private windows (since 1.0.2): a private window counts as away, so nothing of it is kept or sent: no program, no
title, no time. Which windows it can tell are private depends on the system (measured 2026-11-28):
  Windows   Chrome, Edge, Brave, Opera, Firefox and other browsers built on Chromium, in any language
  macOS     Firefox only. Chrome, Edge and Safari give a private window the same title as any other
  Linux     Firefox only. Chrome's private window is the same as its ordinary one in every X11 property
When the system won't say (a window on its way out, a browser this program may not ask), a browser's window counts as
private (1.0.3). It looks every 5 s: a private window opened and closed between two looks is never seen, and those
few seconds count toward the window that was in front before it.

Reading the screen (while Saxi's "Read the screen" is on; Windows and macOS): when a window has been in front for a
moment, and once a minute while it stays, it reads the words on that window with the system's own OCR, here on the
computer, and keeps only a few: its biggest lines and most frequent words. Every word holding a digit, an address,
money or a long code is cut, and a line about a password, card, code or sign-in goes whole, with the line after it.
These are plain rules, not a promise: a password shown with no label beside it is a word like any other. Those few
words go with the window's title, and only if the same window under the same title is still in front once they're
read. The picture is the window's own (not what lies over it on the screen), and is never saved or sent. Never for
private windows, for a program Windows won't name, nor for anything in ~/.saxi/no-screen.txt (chats, mail, banks,
payments and sign-in pages by default; their titles still count). Both lists go by the program's name and the
window's title: a web page is only known by its title.

  saxi-watcher.py open       what a person starts (the installers' shortcut): link this computer in the browser if it
                             isn't linked, start with the computer from now on, then watch
  saxi-watcher.py run        watch (what starts at login; no window)
  saxi-watcher.py install    from a copy of this file: keep it in ~/.saxi, link, start at login, start now
  saxi-watcher.py uninstall  stop it, stop starting at login, unlink this computer
  saxi-watcher.py stop       stop the one that's running
  saxi-watcher.py link       link this computer to a Saxi account again
  saxi-watcher.py status     what it sees right now, and whether Saxi answers
  saxi-watcher.py peek       in 3 s, read the window in front and print exactly what would be sent
  saxi-watcher.py selftest   checks the window-merging and scrubbing logic

Linking: this computer makes its own token and tells Saxi only its SHA-256 (/api/pc/link); Saxi answers with a short
code and the browser opens app.saxi.me/link?code=...; the signed-in person says yes there. The token then lives in
~/.saxi/.env (SAXI_URL, SAXI_TOKEN); it goes to Saxi with every upload, over https only, and never follows a redirect.
SAXI_URL and SAXI_TOKEN in the environment, both together, are used instead (the build's own checks).

Where it sends (since 1.0.4): a copy Saxi hands out (the Microsoft Store package, the Mac app, the Windows and Linux
installers) sends to app.saxi.me and nowhere else, whatever SAXI_URL says. This file run by itself sends to the address
in SAXI_URL: that is how you use it with your own copy of Saxi (SAXI_URL=https://your-app python3 saxi-watcher.py
install).

The Microsoft Store package differs in three ways: Windows starts it at login (the package's own setting: Settings →
Apps → Startup) and starts it again after an update; the token and the windows waiting to be sent sit in the package's
own storage, which Windows removes with it; and removing it can't unlink the computer, so that is done in Saxi (Timer →
Automatic tracking).
"""
import ctypes, ctypes.util, hashlib, json, os, platform, queue, re, secrets, shutil, ssl, subprocess, sys, threading, time
import urllib.error, urllib.parse, urllib.request, uuid, webbrowser
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

VERSION = "1.0.4"
WIN, MAC = os.name == "nt", sys.platform == "darwin"
OS = "windows" if WIN else "mac" if MAC else "linux"
HERE, NAME = Path(__file__).resolve().parent, "saxi-watcher.py"
# A built copy (the Mac app, or one an installer put down with a file named "packaged" beside it) runs where it is.
FROZEN = bool(getattr(sys, "frozen", False))
PACKAGED = FROZEN or (HERE / "packaged").exists()
INSIDE = Path(getattr(sys, "_MEIPASS", HERE))      # where a built copy keeps its own files
APP_URL = "https://app.saxi.me"
# A copy Saxi hands out sends to Saxi and nowhere else. With the address open, a program carrying Saxi's name could be
# put on someone else's computer and made to send what they do to a server of the installer's choosing. This file run
# by itself takes any address: whoever does that runs their own program, with their own copy of Saxi.
# A build's own check runs the built watcher against a stand-in on the same machine, so a copy with a file named
# "test-build" inside it isn't locked. No installer carries one. The Store package can't be given one (Windows keeps
# its files sealed) and a Mac app given one no longer matches its signature; the Windows and Linux installers put
# plain files down, and someone who changes those has made a program of their own, as with this file by itself.
LOCKED = PACKAGED and not (INSIDE / "test-build").exists()


def store_package():
    """The Microsoft Store package this copy runs from (its family name, "Name_publisher"), or "" for any other copy."""
    if not (WIN and PACKAGED):      # a plain copy run by a Python that itself came from the Store is not one
        return ""
    try:
        get, n = ctypes.WinDLL("kernel32").GetCurrentPackageFamilyName, ctypes.c_uint32(0)
        if get(ctypes.byref(n), None) != 122:       # ERROR_INSUFFICIENT_BUFFER: there is a name, n characters long
            return ""
        name = ctypes.create_unicode_buffer(n.value)
        return name.value if get(ctypes.byref(n), name) == 0 else ""
    except (AttributeError, OSError):
        return ""


STORE = store_package()
HOME = Path(os.environ.get("SAXI_HOME") or Path.home() / ".saxi")
# The Store package keeps the link's token and the windows waiting to be sent in its own storage: Windows removes that
# with the package, and removing a package runs nothing of ours. The log and the two lists stay in ~/.saxi.
KEPT = Path(os.environ.get("LOCALAPPDATA", "")) / "Packages" / STORE / "LocalState" if STORE and not os.environ.get("SAXI_HOME") else HOME
OUTBOX, STOP, LOG, IGNORE = KEPT / "outbox.json", HOME / "stop", HOME / "watcher.log", HOME / "ignore.txt"
NO_SCREEN, SCREEN_SCRIPT, ENV = HOME / "no-screen.txt", HOME / "screen.ps1", KEPT / ".env"
ADDED = HOME / "lists-added.txt"       # which of a newer version's words the two lists already got
# Windows' own PowerShell by its full path: a program of that name elsewhere on the PATH is never the one started.
POWERSHELL = str(Path(os.environ.get("SystemRoot") or r"C:\Windows") / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe")
STARTUP = Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup" / "Saxi Watcher.lnk"
LAUNCH_AGENT = Path.home() / "Library" / "LaunchAgents" / "me.saxi.watcher.plist"
XDG_AUTOSTART = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "autostart" / "saxi-watcher.desktop"

TICK = 5               # seconds between looks
SEND_EVERY = 60        # seconds between uploads
AWAY = 180             # no input this long = away, counted from the last input (ActivityWatch's default)
AWAY_WATCHING = 3600   # the same while a call or a video is in front: watching isn't typing
GAP = 30               # a look this much later than the last one (sleep, hibernate) ends the window there
BATCH = 1000           # windows per upload (the API takes 2000)
MAX_OUTBOX = 20000     # offline for days: the oldest go first
SCREEN_EVERY = 60      # a window that stays in front is read again this often
SCREEN_GAP = 15        # and no window more often than this, however fast you switch
LINK_WAIT = 900        # a link code waits this long for a yes in the browser

WATCHING = re.compile(r"zoom|teams|google meet|\bmeet\b|webex|skype|youtube|netflix|prime video|hotstar|jiocinema|vlc|twitch|movies & tv", re.I)
# Firefox says a window is private in its title, in the browser's own language. On Windows that isn't needed (the
# window has its own identity there); on a Mac and on Linux the title is all there is. These are Firefox's words in
# 35 languages, from Mozilla's translation files (browser.ftl, "browser-main-private-suffix-for-content", read
# 2026-11-28); a language without its own shows the English "Private Browsing".
FIREFOX_PRIVATE = """
anonymní prohlížení | duyệt web riêng tư | gizli gezinti | meramban privat | navegación privada | navegação
privada | navegação privativa | navigare privată | navigation privée | navigazione anonima | penjelajahan
pribadi | privat browsing | privat nettlesing | privat surfning | privater modus | privát böngészés |
privénavigatie | tryb prywatny | yksityinen selaus | ιδιωτική περιήγηση | приватний перегляд | приватный
просмотр | גלישה פרטית | التصفح الخاص | مرور ناشناس | ব্যক্তিগত ব্রাউজিং | ਪ੍ਰਾਈਵੇਟ ਬਰਾਊਜ਼ਿੰਗ | అంతరంగిక విహరణ |
ఆంతరంగిక విహారణ | സ്വകാര്യ തിരച്ചിൽ | การท่องเว็บแบบส่วนตัว | การเรียกดูแบบส่วนตัว | プライベートブラウジング | 隐私浏览 |
隱私瀏覽模式 | 사생활 보호 모드
"""
# Tor Browser and Mullvad Browser are private in every window, and say only their name.
PRIVATE = re.compile("inprivate|incognito|private browsing|tor browser|mullvad browser|"
                     + "|".join(re.escape(" ".join(p.split())) for p in FIREFOX_PRIVATE.split("|")), re.I)
BRACKET = re.compile(r"[(（]([^()（）]+)[)）]$")           # "... (Incognito)", and the wide brackets of Japanese and Chinese
UNSEEN = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\s]+$")  # marks with no width that some titles end in
INVISIBLE = re.compile(r"[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]")  # the same marks, anywhere in a title
BROWSER = re.compile(r"chrom|msedge|brave|opera|vivaldi|firefox|safari|browser|librewolf|waterfox|\barc\b|\bzen\b", re.I)
FIREFOX = re.compile(r"firefox|librewolf|waterfox|\bzen\b|tor browser|mullvad", re.I)   # the ones whose title tells
DEFAULT_IGNORE = "# One program or word per line. A window whose program or title contains it is never recorded.\nkeepass\n1password\nbitwarden\nlastpass\ndashlane\nlockapp.exe\nloginwindow\n"
DEFAULT_NO_SCREEN = ("# One program or word per line. A window whose program or title contains it is recorded (program and title),\n"
                     "# but its screen is never read.\nwhatsapp\ntelegram\nsignal\nmessenger\ninstagram\nfacebook\ngmail\noutlook\nmail\n"
                     "bank\nnetbanking\npaytm\nphonepe\ngoogle pay\nrazorpay\nstripe\npaypal\nwallet\ninvoice\ntax\nhealth\n")
# Words a newer version adds to a list: a new list starts with them, one written by an older version gets them once
# (noted in lists-added.txt). Delete a line and it stays deleted.
MORE = (
    ("no-screen-1.0.2", NO_SCREEN, "# Added by Saxi Watcher 1.0.2: more chats.\nslack\ndiscord\nteams\nmessages\ngoogle chat\n"),
    ("ignore-1.0.3", IGNORE, "# Added by Saxi Watcher 1.0.3: more password managers, and the system's own password windows.\n"
                             "passwords\npassword manager\nkeychain\ncredentialuibroker\nwindows security\nenpass\nnordpass\nproton pass\nroboform\nauthenticator\nauthy\n"),
    ("no-screen-1.0.3", NO_SCREEN, "# Added by Saxi Watcher 1.0.3: sign-in and payment pages, more mail, chats and banks.\n"
                                   "password\ncredential\nvault\nsign in\nlog in\nlogin\nverification\ncheckout\npayment\nthunderbird\nproton\nolk.exe\n"
                                   "messaging\nwechat\nzerodha\ngroww\nhdfc\nicici\nrevolut\n"),
)

# What may leave the computer of the words read off a screen (screen_words). A line about a secret goes whole, and the
# line after it (a label above its value). Of the rest, a word goes when it holds a digit, a sign of money, a mark
# that codes and passwords are made of, or runs 25 characters or more; an address goes with the words around its @;
# numbers written as words go too. The same rules run again on Saxi's side (lib/autotrack/activity.ts, scrubScreen).
SECRET = re.compile(r"pass ?(word|code|phrase|key)|\bpass\b|passwd|\bpwd\b|credential|\botp\b|one[- ]time|\bpin\b|cvv|\bcvc\b|card|\bvisa\b|"
                    r"mastercard|\bamex\b|rupay|expir|\bexp\b|account (no|number)|\bifsc\b|\biban\b|\bswift\b|routing|sort code|"
                    r"api[ _-]?key|secret|token|bearer|private key|recovery|mnemonic|seed phrase|verif|authenticat|\b2fa\b|\bmfa\b|"
                    r"security (code|question)|aadhaar|\bpan\b|\bssn\b|social security|sign ?in|log ?in|user ?name|balance|\bupi\b", re.I)
AT = re.compile(r"[\[({<]at[\])}>]", re.I)            # "name [at] place": an address written around the @
NUMBER_WORDS = set("""zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen
eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand lakh lakhs crore crores million
billion""".split())
SCRUB = re.compile(r"\d|[₹$€£¥₩₽!#%^&*=+~|\\<>]|.{25,}")
WORD = re.compile(r"[a-z][a-z0-9._-]*[a-z0-9]")
# Menu and window furniture, and the commonest English words: never worth sending.
CHROME = set("""file edit selection view run terminal help window tools insert format home share search settings new open save close
menu more back forward reload tab tabs bookmarks extensions profile notifications inbox chats status explorer outline timeline
problems output debug console ports spaces utf crlf the and for with this that from your you are was were have has had not but
all can will just into about what when where which there their them they then than also been being its our out over some
such only very most other here like get got let use used using see one two""".split())

NOWIN = 0x08000000                     # CREATE_NO_WINDOW
DETACHED = 0x00000008 | 0x00000200     # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP


def home():
    """~/.saxi, made if it isn't there, and on a Mac or Linux for this person only: it holds the link's token, the
    log, and the windows waiting to be sent."""
    HOME.mkdir(mode=0o700, exist_ok=True)
    if not WIN and HOME.stat().st_mode & 0o077:
        HOME.chmod(0o700)
    if KEPT != HOME:
        KEPT.mkdir(parents=True, exist_ok=True)
    return HOME


def log(msg):
    home()
    if LOG.exists() and LOG.stat().st_size > 1_000_000:
        LOG.unlink()  # ponytail: crude rotation, like dictate.py
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + msg + "\n")


# ---------- what's in front (Windows) ----------

_api = None


def _win32():
    global _api
    if _api:
        return _api
    from ctypes import wintypes as w
    u, k = ctypes.WinDLL("user32", use_last_error=True), ctypes.WinDLL("kernel32", use_last_error=True)
    u.GetForegroundWindow.restype = w.HWND
    u.GetWindowTextLengthW.argtypes = [w.HWND]
    u.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, ctypes.c_int]
    u.GetWindowThreadProcessId.argtypes = [w.HWND, ctypes.POINTER(w.DWORD)]
    u.GetClassNameW.argtypes = [w.HWND, w.LPWSTR, ctypes.c_int]
    u.GetWindow.restype = w.HWND
    u.GetWindow.argtypes = [w.HWND, ctypes.c_uint]
    k.OpenProcess.restype = w.HANDLE
    k.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
    k.QueryFullProcessImageNameW.argtypes = [w.HANDLE, w.DWORD, w.LPWSTR, ctypes.POINTER(w.DWORD)]
    k.CloseHandle.argtypes = [w.HANDLE]
    k.GetTickCount.restype = w.DWORD
    k.CreateMutexW.restype = w.HANDLE
    k.CreateMutexW.argtypes = [ctypes.c_void_p, w.BOOL, w.LPCWSTR]
    _api = u, k, w
    return _api


def idle_seconds(api):
    u, k, w = api

    class LASTINPUTINFO(ctypes.Structure):
        _fields_ = [("cbSize", w.UINT), ("dwTime", w.DWORD)]

    lii = LASTINPUTINFO()
    lii.cbSize = ctypes.sizeof(lii)
    if not u.GetLastInputInfo(ctypes.byref(lii)):
        return 0.0
    return ((k.GetTickCount() - lii.dwTime) & 0xFFFFFFFF) / 1000.0


def window_title(api, hwnd):
    u = api[0]
    n = u.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    u.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def foreground(api):
    """(program, title, window handle) of the window in front, or None (nothing in front, e.g. the lock screen, or a
    window that closed during this look)."""
    u, k, w = api
    hwnd = u.GetForegroundWindow()
    if not hwnd:
        return None
    title = window_title(api, hwnd)
    pid = w.DWORD()
    if not u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid)):
        return None             # gone since the line above: its title is not kept under a program nobody could name
    exe = ""
    h = k.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
    if h:
        try:
            size, path = w.DWORD(1024), ctypes.create_unicode_buffer(1024)
            if k.QueryFullProcessImageNameW(h, 0, path, ctypes.byref(size)):
                exe = os.path.basename(path.value)
        finally:
            k.CloseHandle(h)
    if exe.lower() == "applicationframehost.exe":  # Store apps all run in this host; their title names the app
        exe = title.strip() or exe
    return exe or "unknown", title, hwnd


# ---------- private windows ----------

def marked_private(title, names=(), identity=""):
    """True for a private window, going by what the system says about it:
    - the title itself: Edge's "[InPrivate]", Firefox's "Private Browsing";
    - a name one level below the window that ends in a bracket the title doesn't end in: Chrome, Brave, Opera and the
      other Chromium browsers add "(Incognito)", "(Private)" or "(Guest)" there, each in the person's own language
      ("(anonym)", "(Navigation privée)", wide brackets in Japanese), so the words aren't looked at;
    - Firefox's taskbar identity on Windows, which ends in "PrivateBrowsingAUMID" for its private windows.
    ponytail: a Chrome profile whose own name ends in a bracket ("Work (old)") reads as private, so that profile's
    windows aren't recorded. If someone reports it, compare the bracket with the profile's name."""
    if PRIVATE.search(title) or "privatebrowsing" in identity.lower():
        return True
    own = BRACKET.search(UNSEEN.sub("", title))
    for name in names:
        m = BRACKET.search(UNSEEN.sub("", name or ""))
        if m and not (own and own.group(1) == m.group(1)):
            return True
    return False


class Guid(ctypes.Structure):
    _fields_ = [("a", ctypes.c_ulong), ("b", ctypes.c_ushort), ("c", ctypes.c_ushort), ("d", ctypes.c_ubyte * 8)]


class WinTell:
    """Windows: what a browser window says about itself beyond its title, straight from two system interfaces.
    UI Automation gives the names one level below the window (about 10 ms; in Chrome it switches on only the light
    accessibility of the browser's own buttons, not of pages: measured 2026-11-28). The window's property store gives
    its taskbar identity. Both are COM objects called by their place in the interface, as the Windows SDK lists them."""

    def __init__(self):
        C = ctypes
        self.ole, self.oleaut, self.shell = C.OleDLL("ole32"), C.WinDLL("oleaut32"), C.OleDLL("shell32")
        self.oleaut.SysFreeString.restype, self.oleaut.SysFreeString.argtypes = None, [C.c_void_p]
        self.shell.SHGetPropertyStoreForWindow.argtypes = [C.c_void_p, C.POINTER(Guid), C.POINTER(C.c_void_p)]
        try:
            self.ole.CoInitializeEx(None, 0)
        except OSError:
            pass                                    # this thread already uses COM another way: that works too
        self.uia, self.walker = C.c_void_p(), C.c_void_p()
        self.ole.CoCreateInstance(C.byref(self._guid("{FF48DBA4-60EF-4201-AA87-54103EEF594E}")), None, 1 | 4,        # CUIAutomation
                                  C.byref(self._guid("{30CBE57D-D9D0-452A-AB13-7AC5AC4825EE}")), C.byref(self.uia))  # IUIAutomation
        if self._call(self.uia, 16, C.POINTER(C.c_void_p))(C.byref(self.walker)) != 0 or not self.walker:           # get_RawViewWalker
            raise OSError("no UI Automation walker")

    def _guid(self, text):
        g = Guid()
        self.ole.CLSIDFromString(ctypes.c_wchar_p(text), ctypes.byref(g))
        return g

    @staticmethod
    def _call(obj, index, *argtypes):
        """The index-th method of a COM object."""
        table = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
        fn = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, *argtypes)(table[index])
        return lambda *a: fn(obj, *a)

    def _release(self, obj):
        if obj:
            self._call(obj, 2)()

    def names(self, hwnd):
        """The names of the first few elements right below the window ([] when none has one); None when Windows
        wouldn't say: the window is on its way out, or belongs to a program this one may not ask (run as
        administrator). A browser's ordinary window has one named element there, its second (measured 2026-11-28);
        all of the first 8 are read, in case a later version puts the private one elsewhere. Any call that doesn't
        go through counts as not said (a negative answer is a failure; 0 and above went through)."""
        C = ctypes
        el, child, out = C.c_void_p(), C.c_void_p(), []
        if self._call(self.uia, 6, C.c_void_p, C.POINTER(C.c_void_p))(hwnd, C.byref(el)) < 0 or not el:              # ElementFromHandle
            return None
        try:
            if self._call(self.walker, 4, C.c_void_p, C.POINTER(C.c_void_p))(el, C.byref(child)) < 0:                # GetFirstChildElement
                return None
            for _ in range(8):
                if not child:
                    break
                text = C.c_void_p()
                if self._call(child, 23, C.POINTER(C.c_void_p))(C.byref(text)) < 0:                                  # get_CurrentName
                    return None
                if text:
                    out.append(C.wstring_at(text))
                    self.oleaut.SysFreeString(text)
                nxt = C.c_void_p()
                if self._call(self.walker, 6, C.c_void_p, C.POINTER(C.c_void_p))(child, C.byref(nxt)) < 0:           # GetNextSiblingElement
                    return None
                self._release(child)
                child = nxt
            return [n for n in out if n]
        finally:
            self._release(child)
            self._release(el)

    def identity(self, hwnd):
        """The window's taskbar identity (AppUserModelID), "" when it has none; None when Windows wouldn't say."""
        C = ctypes

        class Key(C.Structure):
            _fields_ = [("fmtid", Guid), ("pid", C.c_ulong)]

        class Value(C.Structure):       # PROPVARIANT: the kind, then the data
            _fields_ = [("vt", C.c_ushort), ("r1", C.c_ushort), ("r2", C.c_ushort), ("r3", C.c_ushort), ("p", C.c_void_p), ("more", C.c_void_p)]

        store = C.c_void_p()
        try:
            self.shell.SHGetPropertyStoreForWindow(hwnd, C.byref(self._guid("{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}")), C.byref(store))
        except OSError:
            return None
        if not store:
            return None
        try:
            key, value = Key(self._guid("{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}"), 5), Value()                         # System.AppUserModel.ID
            if self._call(store, 5, C.POINTER(Key), C.POINTER(Value))(C.byref(key), C.byref(value)) < 0:              # GetValue
                return None
            out = C.wstring_at(value.p) if value.vt == 31 and value.p else ""                                          # 31: a text
            self.ole.PropVariantClear(C.byref(value))
            return out
        finally:
            self._release(store)


# ---------- reading the screen (Windows' own OCR, on this PC) ----------

# The helper this watcher keeps running (written to ~/.saxi/screen.ps1; ASCII only, PowerShell 5.1 reads it as ANSI).
SCREEN_PS = r'''# Saxi watcher's screen reader, written by saxi-watcher.py: reads the words on one window with Windows' own OCR, on
# this PC. One window handle per line on stdin; one JSON line back: {"lines":[{"t":text,"h":height}]}, {"skip":why} or
# {"error":why}. Only a window still in front is read, and the picture never leaves memory. The picture is the
# window's own (PrintWindow), never the screen's: whatever lies over the window, a notification or another program's
# pop-up, is not in it.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class SaxiWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
}
"@
[void][SaxiWin]::SetProcessDpiAwarenessContext([IntPtr](-4))
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, [Type]$type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
function Say($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 4)); [Console]::Out.Flush() }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
while ($null -ne ($req = [Console]::In.ReadLine())) {
  try {
    $h = [IntPtr][Int64]$req
    if ($null -eq $engine) { Say @{ skip = 'no OCR language on this PC' }; continue }
    if ([SaxiWin]::GetForegroundWindow() -ne $h -or [SaxiWin]::IsIconic($h)) { Say @{ skip = 'not in front' }; continue }
    $r = New-Object SaxiWin+RECT
    if (-not [SaxiWin]::GetWindowRect($h, [ref]$r)) { Say @{ skip = 'no bounds' }; continue }
    $w = [Math]::Min($r.Right - $r.Left, 9999); $hh = [Math]::Min($r.Bottom - $r.Top, 9999)
    if ($w -lt 80 -or $hh -lt 40) { Say @{ skip = 'too small' }; continue }
    $bmp = New-Object System.Drawing.Bitmap $w, $hh
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $dc = $g.GetHdc()
    $ok = [SaxiWin]::PrintWindow($h, $dc, 2)      # 2: PW_RENDERFULLCONTENT, so browsers and other drawn-by-GPU windows aren't black
    $g.ReleaseHdc($dc); $g.Dispose()
    if (-not $ok) { $bmp.Dispose(); Say @{ skip = 'no picture' }; continue }
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp); $bmp.Dispose(); $ms.Position = 0
    $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync([System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms))) ([Windows.Graphics.Imaging.BitmapDecoder])
    $sb = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Await ($engine.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
    $sb.Dispose(); $ms.Dispose()
    $out = @(foreach ($l in $res.Lines) { @{ t = $l.Text; h = [Math]::Round((@($l.Words | ForEach-Object { $_.BoundingRect.Height }) | Measure-Object -Average).Average, 1) } })
    Say @{ lines = $out }
  } catch { Say @{ error = $_.Exception.Message } }
}
'''


class Helper:
    """A small program kept running: one request line in, one JSON line back. Started on first use (a PowerShell takes
    ~2 s to start; a read takes ~0.3 s). One that hangs or fails is stopped and left alone for `rest` seconds."""

    def __init__(self, name, cmd, rest=600):
        self.name, self.cmd, self.rest = name, cmd, rest      # cmd() -> the command line that starts it
        self.proc, self.out, self.rest_until, self.started = None, None, 0.0, 0.0

    def _start(self):
        p = subprocess.Popen(self.cmd(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                             encoding="utf-8", creationflags=NOWIN if WIN else 0)
        out = queue.Queue()

        def pump():
            try:
                for line in p.stdout:
                    out.put(line)
            finally:
                out.put("")     # it ended: whoever is waiting for an answer hears so at once, not after the timeout

        threading.Thread(target=pump, daemon=True).start()
        self.proc, self.out, self.started = p, out, time.time()

    def ask(self, line):
        """Its answer as a dict, or None (it isn't there, it hung, or it's resting)."""
        if time.time() < self.rest_until:
            return None
        first = self.proc is None or self.proc.poll() is not None
        try:
            if first:
                self._start()
            self.proc.stdin.write(line + "\n")
            self.proc.stdin.flush()
            answer = json.loads(self.out.get(timeout=30 if first else 8))
        except (OSError, ValueError, queue.Empty) as e:
            log(f"{self.name}: {type(e).__name__}, resting {self.rest} s")
            self.close()
            self.rest_until = time.time() + self.rest
            return None
        if not isinstance(answer, dict):
            return None
        if answer.get("error"):
            log(f"{self.name}: {str(answer['error'])[:160]}")
        return answer

    def close(self):
        p, self.proc = self.proc, None
        if p:
            try:
                p.kill()
                p.wait(timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                pass


def text_lines(answer):
    """A screen reader's answer as [{"t", "h"}], or None (not in front, too small, nothing read)."""
    return [l for l in (answer or {}).get("lines") or [] if isinstance(l, dict)] or None


# ---------- one pair of eyes per system: look() -> (seconds since the last input, the window in front or None) ----------

class WinEye:
    reads = True     # it can read the words on a window

    def __init__(self):
        self.api = _win32()
        self.screen = Helper("screen", self._cmd)
        try:
            self.tell = WinTell()
        except OSError as e:
            self.tell = None
            log(f"can't ask Windows about private windows ({e}): no browser window is recorded")

    def _private(self, hwnd, title):
        """One window: True, False, or None when Windows wouldn't say (the caller then counts a browser as private)."""
        kind = ctypes.create_unicode_buffer(64)
        if not self.api[0].GetClassNameW(hwnd, kind, 64):
            return None                                     # the window is gone: what kind it was can't be known
        if marked_private(title):
            return True
        if kind.value.startswith("Chrome_WidgetWin"):       # Chromium browsers, and apps built on it
            names = self.tell.names(hwnd) if self.tell else None
            # No name at all below a browser's window isn't an ordinary window either: not said.
            return marked_private(title, names) if names else None
        if kind.value == "MozillaWindowClass":
            # Every Firefox window has an identity; none (Windows also gives none for a window that just closed) isn't
            # an ordinary window either: not said.
            identity = self.tell.identity(hwnd) if self.tell else None
            return marked_private(title, (), identity) if identity else None
        return False

    def private(self, fg):
        """Is the window in front a private one? None when Windows wouldn't say. A window that belongs to another (a
        "Save as" opened from a private window) is what its owner is."""
        _, title, hwnd = fg
        answer = self._private(hwnd, title)
        owner = self.api[0].GetWindow(hwnd, 4) if answer is False else None     # 4: GW_OWNER
        return self._private(owner, window_title(self.api, owner)) if owner else answer

    def _cmd(self):
        home()
        if not SCREEN_SCRIPT.exists() or SCREEN_SCRIPT.read_text(encoding="utf-8") != SCREEN_PS:
            SCREEN_SCRIPT.write_text(SCREEN_PS, encoding="utf-8")
        return [POWERSHELL, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(SCREEN_SCRIPT)]

    def look(self):
        return idle_seconds(self.api), foreground(self.api)

    def read(self, hwnd):
        return text_lines(self.screen.ask(str(int(hwnd or 0))))

    def rest(self):
        self.screen.close()     # reading the screen was turned off: no PowerShell left running

    close = rest


class MacEye:
    """macOS, through the helper built from desktop/mac/eye.swift (it sits inside the app): the window in front, the
    time since the last input, and the words on a window (Apple's Vision, on this Mac). Window names and reading
    need the Screen Recording permission; without it only the app's name is seen."""
    reads = True

    def __init__(self):
        # Only ever the helper that came inside the app: a path taken from outside would run whatever it named with
        # this app's Screen Recording permission. A helper that fails is tried again 15 s later: it is all this sees with.
        self.h = Helper("eye", lambda: [str(INSIDE / "saxi-eye")], rest=15)
        self.allowed = None

    def look(self):
        a = self.h.ask("look")
        if not a:
            return 0.0, None
        self.allowed = bool(a.get("screen_ok"))
        if not self.allowed and time.time() - self.h.started > 120:
            self.h.close()      # a permission given since then only shows in a new helper
        fg = (str(a["app"]), str(a.get("title") or ""), a.get("wid")) if a.get("app") else None
        return float(a.get("idle") or 0), fg

    def private(self, fg):
        """Only what the title says, which is Firefox ("— Private Browsing", in the browser's language). Chrome, Edge
        and Safari give a private window the same title as any other (measured on macOS 26, 2026-11-28), so theirs are
        recorded like any other. Asking each browser would take AppleScript and macOS's "wants to control" question
        for every browser: not built, and it needs a real Mac to try. Without the Screen Recording permission there
        are no titles at all, so no Firefox window can be told: none of them is recorded."""
        return True if not self.allowed and FIREFOX.search(fg[0]) else marked_private(fg[1])

    def read(self, wid):
        return text_lines(self.h.ask(f"read {int(wid or 0)}")) if self.allowed else None

    def ask_permission(self):
        """macOS shows its own question the first time; True when it's already allowed."""
        return bool((self.h.ask("ask") or {}).get("ok"))

    def rest(self):
        pass

    def close(self):
        self.h.close()


class XssInfo(ctypes.Structure):
    _fields_ = [("window", ctypes.c_ulong), ("state", ctypes.c_int), ("kind", ctypes.c_int), ("til_or_since", ctypes.c_ulong),
                ("idle", ctypes.c_ulong), ("event_mask", ctypes.c_ulong)]


class X11Eye:
    """Linux on X11, straight from libX11: the active window's class and title, and idle time from the screen-saver
    extension (libXss). It doesn't read the screen.
    ponytail: X11 only. Wayland hides the window in front from programs; GNOME would need a shell extension and KDE
    a KWin script. Add when Linux users ask."""
    reads = False

    def __init__(self):
        C = ctypes
        x = C.CDLL(C.util.find_library("X11") or "libX11.so.6")
        x.XOpenDisplay.restype = C.c_void_p
        x.XOpenDisplay.argtypes = [C.c_char_p]
        x.XDefaultRootWindow.restype = C.c_ulong
        x.XDefaultRootWindow.argtypes = [C.c_void_p]
        x.XInternAtom.restype = C.c_ulong
        x.XInternAtom.argtypes = [C.c_void_p, C.c_char_p, C.c_int]
        x.XGetWindowProperty.argtypes = [C.c_void_p, C.c_ulong, C.c_ulong, C.c_long, C.c_long, C.c_int, C.c_ulong, C.POINTER(C.c_ulong),
                                         C.POINTER(C.c_int), C.POINTER(C.c_ulong), C.POINTER(C.c_ulong), C.POINTER(C.c_void_p)]
        x.XFree.argtypes = [C.c_void_p]
        x.XSetErrorHandler.restype = C.c_void_p
        # Xlib's own handler ends the program on any error, and a window that closes mid-look is one.
        self._quiet = C.CFUNCTYPE(C.c_int, C.c_void_p, C.c_void_p)(lambda display, event: 0)
        x.XSetErrorHandler(self._quiet)
        self.d = x.XOpenDisplay(None)
        if not self.d:
            raise OSError("no X display")
        self.x, self.root, self.xss = x, x.XDefaultRootWindow(self.d), None
        try:
            s = C.CDLL(C.util.find_library("Xss") or "libXss.so.1")
            s.XScreenSaverAllocInfo.restype = C.POINTER(XssInfo)
            s.XScreenSaverQueryInfo.argtypes = [C.c_void_p, C.c_ulong, C.POINTER(XssInfo)]
            self.xss, self.info = s, s.XScreenSaverAllocInfo()
        except OSError:
            log("libXss not found: can't tell when you're away (install libxss1 / libXScrnSaver)")

    def _prop(self, window, name):
        """A window property: a list of numbers (32-bit items; Xlib hands them back as C longs) or bytes, or None."""
        C = ctypes
        kind, fmt, n, left, data = C.c_ulong(), C.c_int(), C.c_ulong(), C.c_ulong(), C.c_void_p()
        got = self.x.XGetWindowProperty(self.d, window, self.x.XInternAtom(self.d, name, False), 0, 1024, False, 0,
                                        C.byref(kind), C.byref(fmt), C.byref(n), C.byref(left), C.byref(data))
        if got != 0 or not data.value:
            return None
        try:
            return list((C.c_ulong * n.value).from_address(data.value)) if fmt.value == 32 else C.string_at(data.value, n.value)
        finally:
            self.x.XFree(data)

    def look(self):
        idle = 0.0
        if self.xss and self.xss.XScreenSaverQueryInfo(self.d, self.root, self.info):
            idle = self.info.contents.idle / 1000.0
        active = self._prop(self.root, b"_NET_ACTIVE_WINDOW")
        window = active[0] if isinstance(active, list) and active else 0
        if not window:
            return idle, None
        text = lambda v: v.decode("utf-8", "replace") if isinstance(v, bytes) else ""
        title = text(self._prop(window, b"_NET_WM_NAME")) or text(self._prop(window, b"WM_NAME"))
        names = [n for n in text(self._prop(window, b"WM_CLASS")).split("\0") if n]    # instance, class: "code", "Code"
        return idle, (names[-1] if names else "unknown", title, window)

    def private(self, fg):
        """Only what the title says, which is Firefox ("Private Browsing", in the browser's language). X11 has nothing
        else: Chrome's Incognito window carries the same title, class and role as its ordinary one (every property
        compared on 2026-11-28), so private windows of Chrome and the browsers built on it are recorded like any other."""
        return marked_private(fg[1])

    def read(self, window):
        return None

    def rest(self):
        pass

    close = rest


def wayland():
    return OS == "linux" and (os.environ.get("XDG_SESSION_TYPE") == "wayland" or bool(os.environ.get("WAYLAND_DISPLAY")))


WAYLAND = ("This computer runs Wayland, which doesn't let programs see which window is in front.\n\nSaxi Watcher works on X11 "
           "for now: at the login screen, choose the X11 session (\"Ubuntu on Xorg\", \"Plasma (X11)\"), then open Saxi Watcher again.")


def eye():
    return WinEye() if WIN else MacEye() if MAC else X11Eye()


def is_private(see, fg):
    """True when the window in front is a private one. When the system wouldn't say (a window on its way out, or the
    interface isn't there), a browser counts as private, and so does a program the system wouldn't name; any other
    program counts as it is."""
    answer = see.private(fg)
    return (bool(BROWSER.search(fg[0])) or fg[0] == "unknown") if answer is None else answer


def norm(text):
    """A program and title as the two lists match them: lower case, single spaces, no marks without width (a title
    whose "Google Chat" hides such a mark between the words still holds "google chat")."""
    return " ".join(INVISIBLE.sub("", text).lower().split())


def scrub(line):
    """One line that isn't about a secret, with every word that could be a number, an address, money or a code cut."""
    toks, drop = line.split(), set()
    for i, tok in enumerate(toks):
        at = bool(AT.fullmatch(tok))
        if "@" in tok or at:                    # an address, also one the OCR pulled apart: "name @ place.com"
            drop.add(i)
            if at or tok.startswith("@"):
                drop.add(i - 1)
            if at or tok.endswith("@"):
                drop.add(i + 1)
        elif SCRUB.search(tok) or tok.lower().strip(".,:;!?()") in NUMBER_WORDS:
            drop.add(i)
    t = re.sub(r"[^\x20-\x7e\xa0-\u024f\u2010-\u2027]", " ", " ".join(tok for i, tok in enumerate(toks) if i not in drop))       # icon glyphs, emoji
    # Only tokens with two letters in a row: icons and stray symbols go.
    return " ".join(tok for tok in t.split() if re.search(r"[A-Za-z]{2}", tok)).strip(" -|:;,.")


def screen_words(lines, title="", budget=300):
    """What one look may send: up to 4 of the biggest lines (titles, headings), then the most frequent words. A line
    about a secret is dropped with the line after it; digits, addresses, money and codes are cut out of the rest
    (see SECRET); words already in the window title are left out. At most `budget` characters.
    ponytail: plain heuristics; a small local model could summarise instead if these words don't name the work."""
    kept, after_secret = [], False
    for l in lines:
        t = str(l.get("t") or "")
        if SECRET.search(t):
            after_secret = True
            continue
        if after_secret:            # the value under its label: "Password" on one line, the password on the next
            after_secret = False
            continue
        t = scrub(t)
        if re.search(r"[A-Za-z]{3}", t):
            kept.append((t, float(l.get("h") or 0)))
    low_title = title.lower()
    words_of = lambda t: [m for m in (w.strip(".,:;!?()[]{}\"'").lower() for w in t.split()) if WORD.fullmatch(m)]
    heads = []
    for t, _ in sorted(kept, key=lambda x: -x[1]):
        ws = [w for w in words_of(t) if len(w) >= 3]
        if len(ws) < 2 or len(t) > 70 or t.lower() in low_title or 2 * sum(w in CHROME for w in ws) >= len(ws):
            continue
        if any(t.lower() in h.lower() for h in heads):
            continue
        heads = [h for h in heads if h.lower() not in t.lower()] + [t]     # a longer line holding a shorter one replaces it
        if len(heads) == 4:
            break
    in_heads = " ".join(heads).lower()
    counts = Counter(w for t, _ in kept for w in words_of(t) if len(w) >= 4 and w not in CHROME)
    common = [w for w, _ in counts.most_common(40) if w not in low_title and w not in in_heads][:12]
    out = " | ".join(heads)
    if common:
        out = f"{out} · {' '.join(common)}" if out else " ".join(common)
    return out if len(out) <= budget else out[:budget].rsplit(" ", 1)[0]


def merge_screen(old, new, cap=400):
    """A window read more than once: what it had, then the new words it didn't."""
    if not old or not new:
        return (old or new or "")[:cap]
    had = set(old.lower().split())
    extra = " ".join(w for w in new.split() if w.lower() not in had)
    return (f"{old} / {extra}" if extra else old)[:cap]


MUTEX = "Local\\SaxiWatcher"
_lock = None


def single_instance():
    """True for the first watcher on this login: it holds the mutex (elsewhere: a lock on ~/.saxi/lock) until it exits."""
    global _lock
    if WIN:
        _lock = _win32()[1].CreateMutexW(None, False, MUTEX)
        return bool(_lock) and ctypes.get_last_error() != 183  # ERROR_ALREADY_EXISTS
    import fcntl
    home()
    _lock = open(HOME / "lock", "w")
    try:
        fcntl.flock(_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError:
        return False


def another_running():
    if WIN:
        k = _win32()[1]
        h = k.CreateMutexW(None, False, MUTEX)
        exists = ctypes.get_last_error() == 183
        if h:
            k.CloseHandle(h)
        return exists
    import fcntl
    home()
    with open(HOME / "lock", "w") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return False
        except OSError:
            return True


# ---------- windows as they come (pure; selftest covers it) ----------

class Recorder:
    """The window in front and the ones before it. The same program and title, looked at again within GAP seconds,
    stretch the open window; a switch ends it at that look and opens the next; away ends it at the last input."""

    def __init__(self, closed=None):
        self.open = None        # {"id", "app", "title", "start", "end"}, epoch seconds
        self.closed = closed or []

    def see(self, now, app, title):
        o = self.open
        if o and now - o["end"] <= GAP:
            o["end"] = now      # it was in front until this look
            if o["app"] == app and o["title"] == title:
                return
        self.close()
        self.open = {"id": str(uuid.uuid4()), "app": app, "title": title, "start": now, "end": now}

    def away(self, since):
        """Nobody at the PC since `since`: windows not sent yet end there (or go), the open one too.
        ponytail: a window that closed and was sent during the 3 idle minutes keeps its time (rare: focus moving
        with no input); keep sent windows for AWAY seconds if that ever shows up in the sessions."""
        self.close()
        kept = []
        for c in self.closed:
            if c["start"] < since:
                c["end"] = min(c["end"], since)
                kept.append(c)
            elif c.get("sent"):  # Saxi has it already: send it again with no length, so the time goes
                c["end"] = c["start"]
                kept.append(c)
        self.closed = kept

    def note_screen(self, words):
        """Words read off the open window: kept with it, and sent with it."""
        if self.open and words:
            self.open["screen"] = merge_screen(self.open.get("screen"), words)

    def close(self):
        o = self.open
        if o and (o["end"] > o["start"] or o.get("sent")):
            self.closed.append(o)
        self.open = None

    def batch(self):
        """What to send now: closed windows (oldest first) and the open one, which grows and is sent again."""
        out = list(self.closed[:BATCH])
        if self.open and self.open["end"] > self.open["start"]:
            out.append(dict(self.open))
        return out

    def sent(self, n, with_open):
        """The first n closed windows reached Saxi, and the open one if `with_open` (marked, so `away` can take its time back)."""
        del self.closed[:n]
        if self.open and with_open:
            self.open["sent"] = True

    def waiting(self):
        """Everything not known to have reached Saxi, the open window included: what the outbox keeps while an upload
        doesn't go through, so a computer switched off while offline loses nothing it saw."""
        o = self.open
        return self.closed + ([dict(o)] if o and o["end"] > o["start"] else [])


class Watch:
    """One look at a time: the window in front goes to the recorder, or the moment counts as away."""

    def __init__(self, see, rec):
        self.see, self.rec = see, rec
        self.ignore, self.no_screen = [], []
        self.screen_on = False      # until Saxi's first answer says the screen may be read
        self.last_read = 0.0
        self.watched = 0.0          # the last look that found a call or a video in front with someone there

    def look(self, now):
        idle, fg = self.see.look()
        # Someone watching a call or a video was there until the last look that saw it, with no key touched. Without
        # this, a call that ended by itself took its whole length with it: the next window found nobody since the
        # last key, which was before the call.
        since = max(now - idle, self.watched)
        if fg is None:
            return self.rec.away(since)
        app, title, handle = fg
        seen = norm(f"{app} {title}")
        if any(w in seen for w in self.ignore):
            return self.rec.away(now)
        watching = bool(WATCHING.search(seen))
        if idle >= (AWAY_WATCHING if watching else AWAY):
            if watching:
                self.watched = 0.0  # an hour with no key: away since the last one, as before
            return self.rec.away(now - idle if watching else since)
        if is_private(self.see, fg):
            return self.rec.away(now)       # nothing from a private window: no program, no title, no time
        if watching:
            self.watched = now
        self.rec.see(now, app, title[:400])
        o = self.rec.open
        # Read once it has stayed in front a moment (not on the way past), then once a minute. Never a program the
        # system wouldn't name: the lists can't know it.
        if (self.screen_on and self.see.reads and o and app != "unknown" and not any(w in seen for w in self.no_screen)
                and now - o["start"] >= TICK and now - o.get("read", 0) >= SCREEN_EVERY and now - self.last_read >= SCREEN_GAP):
            self.last_read = o["read"] = now
            lines = self.see.read(handle)
            # Kept only if the same window under the same title is still in front once the words are read. A tab
            # switched meanwhile (to mail, a bank, a chat) would otherwise be read on the earlier tab's yes.
            if lines and self.see.look()[1] == fg:
                self.rec.note_screen(screen_words(lines, title))


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def as_json(c):
    # A program with no name would make Saxi turn the whole upload away, every minute, with everything behind it.
    out = {"id": c["id"], "app": c["app"].strip()[:120] or "unknown", "title": c["title"][:400], "started_at": iso(c["start"]), "ended_at": iso(c["end"])}
    if c.get("screen"):
        out["screen"] = c["screen"][:400]
    return out


# ---------- config, outbox, upload ----------

AUTOSTART = STARTUP if WIN else LAUNCH_AGENT if MAC else XDG_AUTOSTART


def env_file(path):
    c = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            m = re.match(r"\s*([A-Z_]+)\s*=\s*(.*)$", line)
            if m:
                c[m[1]] = m[2].strip().strip('"')
    return c


def allowed(url, locked=LOCKED):
    """May this copy send to this address? A copy Saxi hands out (LOCKED): to Saxi's own only."""
    return not locked or url == APP_URL or url.startswith(APP_URL + "/")


def config():
    """Where this computer sends and its token: both from the environment (the build's own checks), else both from
    ~/.saxi/.env. Never one from each: a token goes only to the address it was made for. A pair for an address this
    copy may not send to counts as not there, so its token isn't sent to Saxi either."""
    own = env_file(ENV)
    for url, token in ((os.environ.get("SAXI_URL"), os.environ.get("SAXI_TOKEN")), (own.get("SAXI_URL"), own.get("SAXI_TOKEN"))):
        if url and token and allowed(url.rstrip("/")):
            return {"url": url.rstrip("/"), "token": token}
    return None


def list_words(text):
    """The words of a list as it is matched: one per line, lower case; a line starting with # and anything after a
    " #" is a comment."""
    return [w for w in (norm(re.split(r"(?:^|\s)#", l, maxsplit=1)[0]) for l in text.splitlines()) if w]


def listed(path, default):
    """A word list the person edits: written with the default the first time, and given a newer version's words once
    (MORE). A list that can't be read or written counts as its default: a watcher that can't open a file still watches."""
    more = [(key, text) for key, where, text in MORE if where == path]
    try:
        home()
        done = set(ADDED.read_text(encoding="utf-8").split()) if ADDED.exists() else set()
        if not path.exists():
            path.write_text(default + "".join(text for _, text in more), encoding="utf-8")
        else:
            had = path.read_text(encoding="utf-8-sig", errors="replace")
            for key, text in more:
                if key not in done and text.splitlines()[0] not in had:
                    with open(path, "a", encoding="utf-8") as f:
                        f.write("\n" + text)
        if not done.issuperset(key for key, _ in more):
            ADDED.write_text("\n".join(sorted(done | {key for key, _ in more})) + "\n", encoding="utf-8")
        return list_words(path.read_text(encoding="utf-8-sig", errors="replace"))
    except OSError as e:
        log(f"{path.name}: {type(e).__name__}, using the built-in list")
        return list_words(default + "".join(text for _, text in more))


ignore_words = lambda: listed(IGNORE, DEFAULT_IGNORE)
no_screen_words = lambda: listed(NO_SCREEN, DEFAULT_NO_SCREEN)


def valid_window(c):
    """A window as the outbox keeps it. Anything else in the file (a damaged or foreign one) is left out: one bad
    entry would make Saxi turn every upload away."""
    return (isinstance(c, dict) and all(isinstance(c.get(k), str) for k in ("id", "app", "title")) and isinstance(c.get("screen", ""), str)
            and all(isinstance(c.get(k), (int, float)) and not isinstance(c.get(k), bool) for k in ("start", "end"))
            and 0 < c["start"] <= c["end"] < 4e9)


def load_outbox():
    try:
        data = json.loads(OUTBOX.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [c for c in data if valid_window(c)][-MAX_OUTBOX:] if isinstance(data, list) else []


def save_outbox(closed):
    """Written beside the outbox and moved over it, so a computer switched off mid-write leaves the old one whole."""
    try:
        home()
        tmp = OUTBOX.with_name("outbox.tmp")
        with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:   # window titles: this person only
            f.write(json.dumps(closed[-MAX_OUTBOX:]))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, OUTBOX)
    except OSError as e:    # another program holds the file: what's in memory still stands, and the next minute writes again
        log(f"outbox: {type(e).__name__}")


_tls = None


def tls():
    """The system's trusted roots. A built Mac app's Python doesn't know where they are, so they come from the Mac's
    own keychain. Kept for the next call only once there are roots in it: a keychain that didn't answer once is
    asked again."""
    global _tls
    if _tls is None:
        ctx = ssl.create_default_context()
        if MAC and not ctx.cert_store_stats()["x509_ca"]:
            pem = subprocess.run(["/usr/bin/security", "find-certificate", "-a", "-p", "/System/Library/Keychains/SystemRootCertificates.keychain"],
                                 capture_output=True, text=True, timeout=30).stdout
            if pem.strip():
                ctx.load_verify_locations(cadata=pem)
            if not ctx.cert_store_stats()["x509_ca"]:
                return ctx
        _tls = ctx
    return _tls


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Saxi never answers the watcher with a redirect. One followed would carry the token to wherever it points."""

    def redirect_request(self, *args, **kwargs):
        return None


def call(url, body=None, token=None, method="POST"):
    at = urllib.parse.urlsplit(url)
    # https only. Plain http just to this computer itself: the build's check runs a stand-in for Saxi there.
    if at.scheme != "https" and not (at.scheme == "http" and at.hostname in ("127.0.0.1", "localhost")):
        raise ValueError("Saxi is only reached over https")
    if not allowed(url):        # everything this program sends goes through here
        raise ValueError(f"this copy of Saxi Watcher sends to {APP_URL} only")
    headers = {"Content-Type": "application/json", "User-Agent": f"SaxiWatcher/{VERSION} ({OS})"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), method=method, headers=headers)
    opener = urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=tls()))
    with opener.open(req, timeout=30) as r:
        return json.loads(r.read())


def device():
    return (platform.node() or "").split(".")[0].strip()[:80] or "computer"


def post(cfg, windows):
    return call(cfg["url"] + "/api/activity", {"device": device(), "events": [as_json(c) for c in windows]}, cfg["token"])


def answers(cfg):
    """True when Saxi knows this computer, False when it says it doesn't (removed in the app), None when it can't be reached."""
    try:
        post(cfg, [])
        return True
    except urllib.error.HTTPError as e:
        return False if e.code == 401 else None
    except Exception:
        return None


def paused_until(answer):
    p = answer.get("paused_until")
    if not p:
        return 0.0
    if p == "infinity":
        return float("inf")
    try:    # without the fraction of a second: Python before 3.11 only reads fractions of exactly 3 or 6 digits
        return datetime.fromisoformat(re.sub(r"\.\d+", "", str(p)).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return time.time() + 2 * SEND_EVERY     # paused until some time it can't read: paused until Saxi's next answer


def upload(cfg, rec):
    """Sends what's waiting. Saxi's answer ({paused_until, screen}); None when it didn't go through (everything is kept
    for the next try); False when Saxi no longer knows this computer (it was removed in the app)."""
    batch = rec.batch()
    closed_in_batch = min(len(rec.closed), BATCH)
    with_open = len(batch) > closed_in_batch
    try:
        answer = post(cfg, batch)
        if not isinstance(answer, dict) or not isinstance(answer.get("stored"), int):
            raise ValueError("an answer that isn't Saxi's")     # nothing counts as sent on the word of anything else
    except urllib.error.HTTPError as e:
        log(f"upload: HTTP {e.code} {e.read()[:200]!r}")
        if e.code == 401:
            return False
        save_outbox(rec.waiting())
        return None
    except Exception as e:  # offline, timeouts: keep everything for the next try
        log(f"upload: {type(e).__name__}: {str(e)[:200]}")
        save_outbox(rec.waiting())
        return None
    rec.sent(closed_in_batch, with_open)
    save_outbox(rec.closed)
    log(f"sent {len(batch)} windows, stored {answer.get('stored')}, {len(rec.closed)} waiting")
    return answer


# ---------- talking to the person, linking, starting with the computer ----------

def tell(msg, remove=False):
    """Says something to the person: in the terminal when there is one, else in a small window. With `remove` (the Mac,
    which has no list of apps to remove it from) the window also offers that: True when they choose it."""
    if (sys.stdout and sys.stdout.isatty()) or os.environ.get("SAXI_NO_DIALOGS"):
        print(msg, flush=True)
        return False
    try:
        if WIN:
            ctypes.windll.user32.MessageBoxW(0, msg, "Saxi Watcher", 0x40 | 0x10000 | 0x40000)  # info, in front, on top
        elif MAC:
            q = msg.replace("\\", "\\\\").replace('"', '\\"')
            buttons = '{"Remove from this Mac", "OK"}' if remove else '{"OK"}'
            r = subprocess.run(["osascript", "-e", f'display dialog "{q}" with title "Saxi Watcher" buttons {buttons} default button "OK" giving up after 300'],
                               capture_output=True, text=True, timeout=330)
            return "Remove" in r.stdout
        else:
            for cmd in (["zenity", "--info", "--title=Saxi Watcher", "--width=420", "--text=" + msg],
                        ["kdialog", "--title", "Saxi Watcher", "--msgbox", msg], ["notify-send", "Saxi Watcher", msg]):
                if shutil.which(cmd[0]):
                    subprocess.run(cmd, timeout=330)
                    break
    except Exception as e:
        log(f"tell: {type(e).__name__}")
    return False


def link():
    """Links this computer to a Saxi account with one yes in the browser (see the top of this file). The config, or
    None when Saxi didn't answer or nobody said yes in time."""
    url = (os.environ.get("SAXI_URL") or APP_URL).rstrip("/")
    if not allowed(url):
        url = APP_URL
    token = secrets.token_urlsafe(32)
    try:
        code = call(url + "/api/pc/link", {"token_hash": hashlib.sha256(token.encode()).hexdigest(), "device": device(), "os": OS})["code"]
        if not re.fullmatch(r"[A-Z0-9]{8}", str(code)):
            raise ValueError("not a link code")     # only Saxi's own code ever becomes part of an address the browser opens
    except Exception as e:
        log(f"link: {type(e).__name__}: {str(e)[:200]}")
        return None
    page = f"{url}/link?code={code}"
    print(f"To link this computer, say yes at {page}", flush=True)
    log("link: waiting for a yes in the browser")    # never the code or the token
    webbrowser.open(page)
    cfg, end = {"url": url, "token": token}, time.time() + LINK_WAIT
    while time.time() < end:
        time.sleep(4)
        if answers(cfg):
            home()
            with open(os.open(ENV, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:   # only this person reads it
                f.write(f"SAXI_URL={url}\nSAXI_TOKEN={token}\n")
            if not WIN:
                os.chmod(ENV, 0o600)    # one that was already there keeps its old permissions otherwise
            log("link: linked")
            return cfg
    log("link: nobody said yes in time")
    return None


def pythonw():
    p = Path(sys.executable).with_name("pythonw.exe")
    return p if WIN and p.exists() else Path(sys.executable)


def launch_cmd():
    """What starts the watcher: the built app itself, else this file under Python (no console on Windows), from where
    an installer put it or from its copy in ~/.saxi."""
    if FROZEN:
        return [sys.executable, "run"]
    return [str(pythonw()), str((HERE if PACKAGED else HOME) / NAME), "run"]


def autostart(on):
    """Start with the computer (this person's login) from now on, or no longer."""
    if STORE:
        # Windows starts the package itself (its startup task, on from the first time a person opens it; theirs to
        # turn off under Settings → Apps → Startup). What is left to do: remove the shortcut of a Saxi Watcher that
        # the installer file put here before, so that only this one starts.
        try:
            if on:
                STARTUP.unlink(missing_ok=True)
        except OSError as e:
            log(f"the older Saxi Watcher's startup shortcut stays: {type(e).__name__}")
        return
    if not on:
        AUTOSTART.unlink(missing_ok=True)
        return
    cmd = launch_cmd()
    home()
    AUTOSTART.parent.mkdir(parents=True, exist_ok=True)
    if WIN:
        q = lambda s: str(s).replace("'", "''")
        args = " ".join(f'"{a}"' for a in cmd[1:])
        ps = (f"$s=(New-Object -ComObject WScript.Shell).CreateShortcut('{q(STARTUP)}');$s.TargetPath='{q(cmd[0])}';"
              f"$s.Arguments='{q(args)}';$s.WorkingDirectory='{q(HOME)}';$s.Description='Saxi automatic time tracking';$s.Save()")
        subprocess.run([POWERSHELL, "-NoProfile", "-NonInteractive", "-Command", ps], check=True, creationflags=NOWIN)
    elif MAC:
        import plistlib
        LAUNCH_AGENT.write_bytes(plistlib.dumps({"Label": "me.saxi.watcher", "ProgramArguments": cmd, "RunAtLoad": True}))
    else:
        line = " ".join('"%s"' % re.sub(r'(["`$\\])', r"\\\1", a).replace("%", "%%") for a in cmd)   # the desktop entry's own quoting
        XDG_AUTOSTART.write_text("[Desktop Entry]\nType=Application\nName=Saxi Watcher\nComment=Saxi automatic time tracking\n"
                                 f"Exec={line}\nX-GNOME-Autostart-enabled=true\n", encoding="utf-8")


def start():
    """Starts the watcher on its own, so it outlives this command."""
    if WIN:
        subprocess.Popen(launch_cmd(), creationflags=DETACHED, close_fds=True, cwd=str(HOME))
    else:
        subprocess.Popen(launch_cmd(), start_new_session=True, cwd=str(HOME), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)


def stop_running(wait=45):
    """Asks a running watcher to stop (it checks for ~/.saxi/stop every look, and sends what it has) and waits for it."""
    if not another_running():
        return
    home()
    STOP.write_text("stop", encoding="utf-8")
    end = time.time() + wait
    while another_running() and time.time() < end:
        time.sleep(1)
    if not another_running():       # one still busy finds the request when it's back, and removes it as it stops
        STOP.unlink(missing_ok=True)


# ---------- commands ----------

def run():
    if wayland():
        log("Wayland session: the window in front can't be seen, so nothing is watched")
        return
    if not single_instance():
        return
    cfg = config()
    if not cfg:
        log("not linked: open Saxi Watcher to link this computer")
        return
    try:
        see = eye()
    except OSError as e:
        log(f"can't see the windows here: {e}")
        return
    STOP.unlink(missing_ok=True)
    rec = Recorder(load_outbox())
    watch = Watch(see, rec)
    watch.ignore, watch.no_screen = ignore_words(), no_screen_words()
    pause, last_send = 0.0, 0.0
    linked = True
    if STORE:
        # The Store closes a running app to update it; asked like this, Windows starts the watcher again afterwards.
        ctypes.WinDLL("kernel32").RegisterApplicationRestart("-m saxi-watcher run", 0)
    log(f"started {VERSION} on {device()} ({OS}), sending to {cfg['url']}")
    while linked and not STOP.exists():
        now = time.time()
        try:
            if now < pause:
                rec.away(now)
            else:
                watch.look(now)
            if now - last_send >= SEND_EVERY:
                last_send = now
                answer = upload(cfg, rec)
                if answer is False:
                    linked = False
                elif answer is not None:
                    pause, watch.screen_on = paused_until(answer), bool(answer.get("screen"))
                    if not watch.screen_on:
                        see.rest()
                watch.ignore, watch.no_screen = ignore_words(), no_screen_words()  # edits to the lists apply within a minute
        except Exception as e:  # one bad look never stops the watcher
            log(f"tick: {type(e).__name__}: {str(e)[:200]}")
        if linked:
            time.sleep(TICK)
    see.close()
    rec.close()
    if linked:
        upload(cfg, rec)
    else:   # removed in the app: what it saw since goes, and it neither watches nor starts with the computer until it's linked again
        save_outbox([])
        autostart(False)
        if env_file(ENV).get("SAXI_TOKEN") == cfg["token"]:
            ENV.unlink(missing_ok=True)     # a token Saxi no longer knows opens nothing
        log("Saxi doesn't know this computer any more: open Saxi Watcher to link it again")
    STOP.unlink(missing_ok=True)
    log("stopped")


MAC_PERMISSION = ("\n\nOne more thing: macOS just asked about Screen Recording. Allow Saxi Watcher under System Settings → Privacy & "
                  "Security → Screen & System Audio Recording. That lets it see window names and read a few words off the window in "
                  "front, on this Mac; no picture is kept or sent. Without it, Saxi only sees which app is in front, and "
                  "nothing of Firefox (its private windows can't be told apart then).")


def open_():
    """What a person starts (after installing, or from the Start menu / Applications / the app menu): links this
    computer if it isn't, starts with the computer from now on, says so, then watches."""
    if wayland():
        return tell(WAYLAND)
    if MAC and FROZEN and ("/AppTranslocation/" in sys.executable or sys.executable.startswith("/Volumes/")):
        return tell("Drag Saxi Watcher into the Applications folder first, then open it from there.")
    cfg = config()
    first = not cfg or answers(cfg) is False
    if first and not link():
        return tell("This computer isn't linked yet.\n\nOpen Saxi Watcher again for a fresh link, sign in to Saxi in the browser, "
                    "then press “Link this computer”.")
    ignore_words(), no_screen_words()  # write the default lists
    autostart(True)
    note = ""
    if MAC:
        m = MacEye()
        note = "" if m.ask_permission() else MAC_PERMISSION
        m.close()
    if tell(f"{'This computer is linked. ' if first else ''}Saxi Watcher is on, and starts with the computer.{note}\n\n"
            "Pause it or turn it off in Saxi: Timer → Automatic tracking."
            + ("\n\nTo remove it: uninstall Saxi Watcher from the Start menu, then remove this computer in Saxi, in the same place."
               if STORE else ""), remove=MAC and not first):
        return uninstall()
    stop_running()  # an older copy, or the one already going: this one takes over
    run()


def install():
    """From a copy of this file (a checkout, or the one file on Linux): keeps it in ~/.saxi, links this computer if it
    isn't, starts at login, starts now (restarts a running one)."""
    if wayland():
        sys.exit(WAYLAND)
    home()
    dest = HOME / NAME
    if not PACKAGED and Path(__file__).resolve() != dest.resolve():
        shutil.copy2(__file__, dest)
    cfg = config()
    if (not cfg or answers(cfg) is False) and not link():
        sys.exit("Not linked: Saxi didn't answer, or nobody pressed “Link this computer” in the browser. Run this again.")
    ignore_words(), no_screen_words()  # write the default lists
    autostart(True)
    stop_running()  # an older copy, if one runs
    start()
    print(f"Installed: {launch_cmd()[1 if not FROZEN else 0]}\nStarts at login: {AUTOSTART}\nRunning now. Log: {LOG}\nNever record a program: add it to {IGNORE}\n"
          f"Never read a program's screen: add it to {NO_SCREEN}\nSee what reading the screen sends: python \"{dest}\" peek")


def uninstall():
    stop_running()
    autostart(False)
    own, told = env_file(ENV), True
    if own.get("SAXI_URL") and own.get("SAXI_TOKEN"):
        try:
            call(own["SAXI_URL"].rstrip("/") + "/api/pc/link", token=own["SAXI_TOKEN"], method="DELETE")
        except Exception as e:
            told = isinstance(e, urllib.error.HTTPError) and e.code == 401      # Saxi already didn't know it
            log(f"unlink: {type(e).__name__}")
        ENV.unlink(missing_ok=True)     # the token goes either way: nothing on this computer can send as it any more
    OUTBOX.unlink(missing_ok=True)
    tell("Saxi Watcher is off this computer: stopped, no longer starting at login"
         + (", unlinked." if told else ".\nSaxi couldn't be reached to take this computer off your list: remove it in Saxi under "
                                       "Timer → Automatic tracking.")
         + (" Now drag it from Applications to the Bin." if MAC and FROZEN else "") + f"\nKept: {HOME} (its log and your two lists).")


def relink():
    sys.exit(None if link() else "Not linked: Saxi didn't answer, or nobody pressed “Link this computer” in the browser.")


def status():
    see = eye()
    idle, fg = see.look()
    front = "(nothing)" if not fg else "a private window (nothing is recorded)" if is_private(see, fg) else f"{fg[0]} - title hidden here"
    see.close()
    print(f"In front: {front} - idle {idle:.0f} s")
    cfg = config()
    if not cfg:
        sys.exit("Not linked to Saxi yet: open Saxi Watcher.")
    try:
        p = post(cfg, []).get("paused_until")
        print(f"Saxi at {cfg['url']} answers: {'paused until ' + p if p else 'tracking on'}")
    except urllib.error.HTTPError as e:
        print(f"Saxi at {cfg['url']} answered HTTP {e.code}: {e.read()[:200]!r}")
    except Exception as e:
        print(f"Saxi at {cfg['url']} can't be reached: {type(e).__name__}: {str(e)[:200]}")
    kind = "from the Microsoft Store" if STORE else "from Saxi's installer" if PACKAGED else "this file by itself"
    print(f"Version {VERSION}, {kind}{', sends to ' + APP_URL + ' only' if LOCKED else ''} - starts at login: "
          f"{'set in Windows (Settings, Apps, Startup)' if STORE else 'yes' if AUTOSTART.exists() else 'no'}"
          f" - running: {'yes' if another_running() else 'no'} - waiting to send: {len(load_outbox())}")


def peek():
    """Reads the window in front in 3 s (switch to it) and prints exactly what reading the screen would send for it."""
    sys.stdout.reconfigure(errors="replace")
    see = eye()
    if not see.reads:
        sys.exit("On Linux the screen isn't read: only the program and the window title are sent.")
    print("Reading the window in front in 3 seconds: switch to it now.")
    time.sleep(3)
    _, fg = see.look()
    if fg is None:
        sys.exit("Nothing in front.")
    app, title, handle = fg
    seen = norm(f"{app} {title}")
    if is_private(see, fg) or app == "unknown" or any(w in seen for w in ignore_words() + no_screen_words()):
        sys.exit(f"{app}: never read (a private window, a program Windows won't name, or listed in {IGNORE.name} or {NO_SCREEN.name}).")
    t0 = time.time()
    lines = see.read(handle) or []
    see.close()
    print(f"{app}: {len(lines)} lines of text in {time.time() - t0:.1f} s (first read includes starting the reader).")
    print(f"Would send with its title:\n  {screen_words(lines, title) or '(nothing)'}")


def selftest():
    sw = screen_words([
        {"t": "Notes editor: drag list items", "h": 27}, {"t": "Password: hunter2", "h": 15},
        {"t": "ring 98765 43210 or write to pratush@example.com", "h": 15}, {"t": "File Edit Selection View Help", "h": 14},
        {"t": "markdown-editor.tsx outline.ts outline.ts", "h": 14}, {"t": "Paid ₹4,000 to the card ending 4242", "h": 14},
    ], "Claude Code")
    assert sw.startswith("Notes editor: drag list items"), sw
    assert "outline.ts" in sw and "markdown-editor.tsx" in sw, sw
    for secret in ("hunter2", "98765", "pratush", "4,000", "4242", "Selection"):
        assert secret not in sw, (secret, sw)
    assert screen_words([{"t": "x" * 40 + " abcd", "h": 9}] * 3) == "abcd", screen_words([{"t": "x" * 40 + " abcd", "h": 9}] * 3)
    assert len(screen_words([{"t": f"word{c}" * 3, "h": 9} for c in "abcdefghijklmnop"], budget=50)) <= 50
    assert merge_screen("a b", "b c") == "a b / c" and merge_screen("", "x") == "x"
    # What two outside audits (2026-11-28) got past 1.0.2's rules: none of it leaves now.
    for line, secret in (
            ("Current credential: Tr0ub4dor", "Tr0ub4dor"), ("Your verification code is AB12CD34", "AB12CD34"),
            ("Your recovery phrase is maple river stone", "maple"), ("Email: jane [at] example [dot] com", "jane"),
            ("Email: jane [at] example [dot] com", "example"), ("Total: five thousand rupees", "thousand"),
            ("Visa llll llll llll llll", "llll"), ("Pwd: hunter2", "hunter"), ("Admin access: BlueSky!92", "BlueSky"),
            ("Verification code: AB12-CD34", "AB12"), ("Enter code AX49KQ to verify", "AX49KQ"), ("Transfer Rs.99.50 to John", "99"),
            ("Price USD49.99 or EUR85.00", "49"), ("Age:34 Apt:12B Floor:09", "12B"), ("Contact alice @ example.com", "alice"),
            ("Contact alice @ example.com", "example.com"), ("Send to alice@example .com", "alice"), ("Visa exp:08/29 John Doe", "John")):
        out = screen_words([{"t": "Quarterly planning notes", "h": 30}, {"t": line, "h": 20}, {"t": "roadmap review roadmap", "h": 12}])
        assert secret.lower() not in out.lower() and "planning" in out, (line, out)
    out = screen_words([{"t": "Quarterly planning notes", "h": 30}, {"t": "Password", "h": 20}, {"t": "correct horse battery staple", "h": 20}])
    assert "horse" not in out and "planning" in out, out     # a label on one line, its value on the next
    r = Recorder()
    r.see(0, "Code.exe", "a.ts")
    r.note_screen("drag list")
    r.note_screen("list items")
    assert as_json(r.open)["screen"] == "drag list / items", as_json(r.open)
    assert "screen" not in as_json({"id": "x", "app": "a", "title": "t", "start": 0, "end": 1})
    spans = lambda r: [(c["title"], c["start"], c["end"]) for c in r.closed]
    r = Recorder()
    r.see(0, "Code.exe", "a.ts")
    r.see(5, "Code.exe", "a.ts")
    r.see(10, "chrome.exe", "Gmail")           # a switch: a.ts was in front until this look
    assert spans(r) == [("a.ts", 0, 10)], spans(r)
    r.see(15, "chrome.exe", "Gmail")
    r.see(200, "chrome.exe", "Gmail")          # 185 s later (the PC slept): Gmail ends at its last look
    assert spans(r)[-1] == ("Gmail", 10, 15) and r.open["start"] == 200, spans(r)
    for t in range(205, 400, 5):
        r.see(t, "Code.exe", "b.ts")           # Gmail 200-205, then b.ts from 205
    r.away(380)                                # nobody since 380: b.ts ends there
    assert r.open is None and spans(r)[-2:] == [("Gmail", 200, 205), ("b.ts", 205, 380)], spans(r)
    assert all(c["end"] >= c["start"] for c in r.batch())
    r.sent(len(r.closed), False)
    assert r.closed == []
    for t in range(500, 520, 5):
        r.see(t, "Code.exe", "c.ts")
    r.sent(0, True)                            # c.ts went out while open
    r.away(490)                                # away since before it began: sent again with no length
    assert spans(r) == [("c.ts", 500, 500)], spans(r)
    for t in range(600, 620, 5):
        r.see(t, "x.exe", "y")
    r.away(590)                                # never sent: dropped
    assert spans(r) == [("c.ts", 500, 500)], spans(r)
    r.see(700, "a.exe", "z")
    r.see(703, "b.exe", "w")                   # z was in front 3 s; b.exe opens at 703 with no length yet
    r.close()
    assert spans(r)[-1] == ("z", 700, 703), spans(r)
    assert as_json({"id": "x", "app": "a", "title": "t", "start": 0, "end": 1.5})["ended_at"] == "1970-01-01T00:00:01.500Z"
    # Private windows, with the names Windows gave on 2026-11-28 (Chrome 147, Edge, Brave 1.100, Opera, Firefox 160).
    chrome = "Example Domain - Google Chrome"
    for below in ("Example Domain - Google Chrome (Incognito)", "Example Domain - Google Chrome (Guest)", "Example Domain - Google Chrome (anonym)",
                  "Example Domain - Google Chrome (Navigation privée)", "Example Domain - Google Chrome（シークレット モード）",
                  "Example Domain - Chrome (시크릿 모드)", "Example Domain - Google Chrome (Incognito)\u200f"):
        assert marked_private(chrome, [below]), below
    assert marked_private("Example Domain - Brave", ["Example Domain - Brave (Private)"])
    assert marked_private("Example Domain - Opera", ["Example Domain - Opera (Private)"])
    assert marked_private("Example Domain - [InPrivate] - Microsoft\u200b Edge", ["Example Domain - Microsoft Edge (InPrivate)"])
    assert marked_private("Example Domain — Mozilla Firefox Private Browsing")
    assert marked_private("Example Domain — Mozilla Firefox", (), "E0881BB7F7A971CC;PrivateBrowsingAUMID")
    for title, below, identity in ((chrome, [chrome], ""), (chrome, [], ""), (chrome, ["Example Domain - Google Chrome - Person 1"], ""),
                                   ("Example Domain - Profile 1 - Microsoft\u200b Edge", ["Example Domain - Microsoft Edge"], ""),
                                   ("Example Domain — Mozilla Firefox", (), "E0881BB7F7A971CC"),
                                   ("Song (Remastered)", ["Song (Remastered)"], ""), ("notes.md - Code", ["notes.md - Code"], "")):
        assert not marked_private(title, below, identity), (title, below)

    class Eye:      # the system wouldn't say: a browser counts as private, another program as it is
        private = staticmethod(lambda fg: None)
    assert is_private(Eye, ("chrome.exe", "x", 0)) and is_private(Eye, ("Brave Browser", "x", 0)) and not is_private(Eye, ("Code.exe", "x", 0))
    assert is_private(Eye, ("unknown", "x", 0))     # a program the system wouldn't name, either
    # The private name may sit anywhere among the names below the window; an ordinary window has none in brackets.
    assert marked_private(chrome, ["Chrome Legacy Window", "Example Domain - Google Chrome (Incognito)"])
    assert not marked_private(chrome, ["Chrome Legacy Window", chrome]) and marked_private("New Identity - Tor Browser")
    m = MacEye()    # a Mac without the Screen Recording permission has no titles: no Firefox window is recorded
    m.allowed = False
    assert m.private(("Firefox", "", 1)) is True and m.private(("Google Chrome", "", 1)) is False
    m.allowed = True
    assert m.private(("Firefox", "Example - Mozilla Firefox", 1)) is False

    # The two lists: comments, capitals, and marks without width inside a title.
    zw = chr(0x200b)
    assert list_words("# a comment\nSlack # work chat\n\n  Google  Chat\n#x\nc# corner\n") == ["slack", "google chat", "c# corner"]
    assert "google chat" in norm(f"chrome.exe Google{zw} Chat - Google Chrome") and "google chat" in norm("Google" + chr(0xa0) + "Chat")
    # The outbox: only whole windows come back from the file, and a program always has a name.
    ok = {"id": "x", "app": "a", "title": "t", "start": 5.0, "end": 6.0}
    assert valid_window(ok) and valid_window(dict(ok, screen="words"))
    for bad in ({}, [], "x", dict(ok, app=None), dict(ok, start="5"), dict(ok, end=1.0), dict(ok, screen=3), dict(ok, end=float("inf"))):
        assert not valid_window(bad), bad
    assert as_json(dict(ok, app="   "))["app"] == "unknown"
    # A pause's end, with any number of digits after the second (Python before 3.11 reads only 3 or 6).
    at = datetime(2026, 11, 28, 13, 47, 0, tzinfo=timezone.utc).timestamp()
    for text in ("2026-11-28T13:47:00+00:00", "2026-11-28T13:47:00.1+00:00", "2026-11-28T13:47:00.12+00:00", "2026-11-28T13:47:00.123456Z"):
        assert paused_until({"paused_until": text}) == at, text
    assert paused_until({}) == 0 and paused_until({"paused_until": "infinity"}) == float("inf") and paused_until({"paused_until": "soon"}) > time.time()
    for url in ("http://example.com/api", "ftp://app.saxi.me/api", "//app.saxi.me/api"):    # https, or nothing is sent
        try:
            call(url, token="t")
            raise AssertionError(url)
        except ValueError:
            pass
    # A copy Saxi hands out sends to Saxi only; this file by itself, to whatever address it is given.
    assert allowed(APP_URL, True) and allowed(APP_URL + "/api/activity", True)
    for url in ("https://app.saxi.me.example.com/api/activity", "https://app.saxi.me@example.com/api/activity", "https://example.com/api/activity",
                "https://APP.SAXI.ME/api/activity", "https://app.saxi.me:8443/api/activity", "http://127.0.0.1:8000/api/activity"):
        assert not allowed(url, True) and allowed(url, False), url

    class Fake:     # an eye that sees what the test says
        reads = True

        def __init__(self):
            self.idle, self.fg, self.words, self.then, self.hidden = 0.0, None, None, None, False

        def look(self):
            return self.idle, self.fg

        def private(self, fg):
            return self.hidden

        def read(self, handle):
            if self.then:
                self.fg = self.then     # the window in front changes while its words are read
            return self.words

    see, r = Fake(), Recorder()
    w = Watch(see, r)
    w.ignore, w.no_screen, w.screen_on = ["1password"], ["bank"], True
    see.fg = ("Zoom.exe", "Zoom Meeting", 1)
    for t in range(1000, 3701, 5):             # a 45-minute call, no key touched
        see.idle = t - 1000
        w.look(t)
    see.fg, see.idle = ("Code.exe", "a.ts", 2), 2705
    w.look(3705)                               # the other side ended it: the call's time stays
    assert spans(r) == [("Zoom Meeting", 1000, 3700)] and r.open is None, spans(r)
    r.closed.clear()
    see.fg = ("vlc.exe", "film - VLC", 3)
    for t in range(10000, 13601, 5):           # a film left running: after an hour with no key, away since the last one
        see.idle = t - 10000
        w.look(t)
    assert r.open is None and r.closed == [], spans(r)
    see.idle, see.fg, see.hidden = 0, ("chrome.exe", "a private page - Google Chrome", 4), True
    w.look(20000), w.look(20005)               # a private window: nothing
    see.hidden, see.fg = False, ("app.exe", f"1Pass{zw}word", 5)
    w.look(20010), w.look(20015)               # on the ignore list, through a mark without width: nothing
    assert r.open is None and r.closed == [], spans(r)
    see.fg, see.words = ("chrome.exe", "Docs - Google Chrome", 6), [{"t": "Quarterly planning notes", "h": 30}]
    w.look(30000), w.look(30005)               # read once it has stayed a moment
    assert "planning" in r.open.get("screen", ""), r.open
    see.fg, see.then = ("chrome.exe", "Sheet - Google Chrome", 6), ("chrome.exe", "Inbox - Gmail - Google Chrome", 6)
    w.look(30100), w.look(30105)               # the tab changed while it was read: the words are dropped
    assert r.open["title"].startswith("Sheet") and "screen" not in r.open, r.open
    see.then, see.fg = None, ("chrome.exe", "HDFC Bank - Google Chrome", 7)
    w.look(30200), w.look(30205)               # on the no-screen list
    assert r.open["title"].startswith("HDFC") and "screen" not in r.open, r.open
    see.fg = ("unknown", "Some window", 8)
    w.look(30300), w.look(30305)               # a program the system wouldn't name
    assert r.open["app"] == "unknown" and "screen" not in r.open, r.open
    print("selftest ok")


if __name__ == "__main__":
    # With nothing after it: a built copy was opened by a person; a plain copy is what the login shortcut starts.
    cmd = sys.argv[1] if len(sys.argv) > 1 else ("open" if PACKAGED else "run")
    {"open": open_, "run": run, "install": install, "uninstall": uninstall, "stop": stop_running, "link": relink, "status": status,
     "peek": peek, "selftest": selftest}.get(cmd, lambda: sys.exit(__doc__))()
