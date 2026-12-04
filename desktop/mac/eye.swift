// Saxi watcher's eyes on macOS, kept running by saxi-watcher.py (MacEye): one request per line on stdin, one JSON line
// back on stdout.
//   look        -> {"app", "title", "wid", "idle", "screen_ok"}   the window in front ("app" missing: locked, or none)
//   read <wid>  -> {"lines": [{"t": text, "h": height}]} | {"skip": why}
//   ask         -> {"ok": bool}   macOS asks for Screen Recording the first time it's called
// Window names and reading need the Screen Recording permission (screen_ok). A window's picture stays in memory:
// Vision reads it here, on this Mac, and it's dropped. Built by .github/workflows/watchers.yml for both chips.
import CoreGraphics
import Foundation
import ScreenCaptureKit
import Vision

func say(_ o: [String: Any]) {
    if let d = try? JSONSerialization.data(withJSONObject: o), let s = String(data: d, encoding: .utf8) {
        print(s)
        fflush(stdout)
    }
}

/// The ordinary window in front: the list comes front to back, and apps' own windows live on layer 0.
func front() -> [String: Any]? {
    if let s = CGSessionCopyCurrentDictionary() as? [String: Any], (s["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue == true {
        return nil
    }
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return nil
    }
    for w in list {
        guard (w[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
              let b = w[kCGWindowBounds as String] as? [String: Any],
              let width = (b["Width"] as? NSNumber)?.doubleValue, let height = (b["Height"] as? NSNumber)?.doubleValue,
              width >= 80, height >= 40,
              ((w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1) > 0 else { continue }
        return ["app": (w[kCGWindowOwnerName as String] as? String) ?? "unknown",
                "title": (w[kCGWindowName as String] as? String) ?? "",
                "wid": (w[kCGWindowNumber as String] as? NSNumber)?.intValue ?? 0]
    }
    return nil
}

/// Screen pixels per point (2 on a Retina display).
func scale() -> Double {
    guard let m = CGDisplayCopyDisplayMode(CGMainDisplayID()), m.width > 0 else { return 2 }
    return Double(m.pixelWidth) / Double(m.width)
}

typealias OldCapture = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?

/// One window's picture, in memory.
func picture(_ wid: CGWindowID) async -> CGImage? {
    if #available(macOS 14.0, *) {
        if let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true),
           let w = content.windows.first(where: { $0.windowID == wid }) {
            let cfg = SCStreamConfiguration()
            cfg.width = min(Int(Double(w.frame.width) * scale()), 6000)
            cfg.height = min(Int(Double(w.frame.height) * scale()), 6000)
            cfg.showsCursor = false
            if let img = try? await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: w), configuration: cfg) {
                return img
            }
        }
    }
    // Before macOS 14, or when ScreenCaptureKit says no: the older call, found at run time (newer SDKs hide it).
    guard let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else { return nil }
    let old = unsafeBitCast(sym, to: OldCapture.self)
    return old(CGRect.null, 1 << 3, wid, 1 | (1 << 3))?.takeRetainedValue()   // this window only; no shadow, full resolution
}

/// The lines of text on a picture, each with its height in pixels (bigger = a heading).
func words(_ img: CGImage) -> [[String: Any]] {
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = false
    do { try VNImageRequestHandler(cgImage: img, options: [:]).perform([req]) } catch { return [] }
    return (req.results ?? []).compactMap { (o: VNRecognizedTextObservation) -> [String: Any]? in
        guard let best = o.topCandidates(1).first else { return nil }
        return ["t": best.string, "h": (Double(o.boundingBox.height) * Double(img.height) * 10).rounded() / 10]
    }
}

_ = CGMainDisplayID()   // meets the window server before ScreenCaptureKit needs it
while let line = readLine() {
    let parts = line.split(separator: " ")
    switch parts.first.map(String.init) ?? "" {
    case "look":
        var o = front() ?? [:]
        o["idle"] = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
        o["screen_ok"] = CGPreflightScreenCaptureAccess()
        say(o)
    case "read":
        let wid = parts.count > 1 ? (Int(parts[1]) ?? 0) : 0
        if wid == 0 || (front()?["wid"] as? Int) != wid {
            say(["skip": "not in front"])
        } else if let img = await picture(CGWindowID(wid)) {
            say(["lines": words(img)])
        } else {
            say(["skip": "no picture"])
        }
    case "ask":
        say(["ok": CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess()])
    default:
        say(["error": "unknown request"])
    }
}
