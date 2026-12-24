import AppKit
import CoreGraphics
import CoreImage
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

public struct CapturedFrameMeta: Equatable, Sendable {
    public let sequence: UInt32
    public let displayId: Int
    public let width: Int
    public let height: Int
    public let changedRect: [Int] // [x, y, w, h] in frame pixels
    public let changeRatio: Double // true fraction (0.0...1.0) of changed screen tiles
}

/// Fast grid-based visual change estimator on downsampled grayscale tiles.
public final class FrameDiffEstimator {
    private let gridW = 64
    private let gridH = 36
    private var previousLuma: [UInt8]?

    public init() {}

    public func reset() {
        previousLuma = nil
    }

    /// Estimate changed bounding box `[x, y, w, h]` AND true changed tile fraction `0.0...1.0`.
    public func changedMetrics(for cgImage: CGImage, frameWidth: Int, frameHeight: Int) -> (rect: [Int], ratio: Double) {
        guard frameWidth > 0, frameHeight > 0 else { return ([0, 0, 0, 0], 0.0) }
        let sample = Self.downsampleGrayscale(cgImage, width: gridW, height: gridH)
        defer { previousLuma = sample }
        guard let prev = previousLuma, prev.count == sample.count else {
            return ([0, 0, frameWidth, frameHeight], 1.0)
        }
        return Self.computeChangedMetrics(
            previous: prev,
            current: sample,
            gridWidth: gridW,
            gridHeight: gridH,
            frameWidth: frameWidth,
            frameHeight: frameHeight
        )
    }

    public static func computeChangedRect(
        previous: [UInt8],
        current: [UInt8],
        gridWidth: Int,
        gridHeight: Int,
        frameWidth: Int,
        frameHeight: Int,
        pixelThreshold: Int = 14
    ) -> [Int] {
        computeChangedMetrics(
            previous: previous,
            current: current,
            gridWidth: gridWidth,
            gridHeight: gridHeight,
            frameWidth: frameWidth,
            frameHeight: frameHeight,
            pixelThreshold: pixelThreshold,
            skipMenuBarRow: false
        ).rect
    }

    public static func computeChangedMetrics(
        previous: [UInt8],
        current: [UInt8],
        gridWidth: Int,
        gridHeight: Int,
        frameWidth: Int,
        frameHeight: Int,
        pixelThreshold: Int = 15,
        skipMenuBarRow: Bool = true
    ) -> (rect: [Int], ratio: Double) {
        guard previous.count == current.count, previous.count == gridWidth * gridHeight else {
            return ([0, 0, frameWidth, frameHeight], 1.0)
        }
        var minX = gridWidth
        var minY = gridHeight
        var maxX = -1
        var maxY = -1
        var changedCount = 0
        // Skip row 0 (macOS menu-bar clock / ClashX speed meter) and bottom-center Floating Bar zone
        // when skipMenuBarRow is enabled so status/HUD updates never trigger false screen-watch diffs.
        let startY = (skipMenuBarRow && gridHeight > 4) ? 1 : 0
        let barYCut = Int(Double(gridHeight) * 0.76)
        let barXLo = Int(Double(gridWidth) * 0.22)
        let barXHi = Int(Double(gridWidth) * 0.78)

        for y in startY..<gridHeight {
            let row = y * gridWidth
            for x in 0..<gridWidth {
                if skipMenuBarRow && y >= barYCut && x >= barXLo && x < barXHi {
                    continue
                }
                let diff = abs(Int(current[row + x]) - Int(previous[row + x]))
                if diff >= pixelThreshold {
                    changedCount += 1
                    if x < minX { minX = x }
                    if x > maxX { maxX = x }
                    if y < minY { minY = y }
                    if y > maxY { maxY = y }
                }
            }
        }

        if changedCount == 0 || maxX < minX || maxY < minY {
            return ([0, 0, 0, 0], 0.0)
        }

        let totalCells = max(1, (gridHeight - startY) * gridWidth)
        let ratio = min(1.0, Double(changedCount) / Double(totalCells))

        let scaleX = Double(frameWidth) / Double(gridWidth)
        let scaleY = Double(frameHeight) / Double(gridHeight)
        let rx = max(0, Int(floor(Double(minX) * scaleX)))
        let ry = max(0, Int(floor(Double(minY) * scaleY)))
        let rw = min(frameWidth - rx, max(1, Int(ceil(Double(maxX - minX + 1) * scaleX))))
        let rh = min(frameHeight - ry, max(1, Int(ceil(Double(maxY - minY + 1) * scaleY))))
        return ([rx, ry, rw, rh], ratio)
    }

    private static func downsampleGrayscale(_ image: CGImage, width: Int, height: Int) -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: width * height)
        let colorSpace = CGColorSpaceCreateDeviceGray()
        bytes.withUnsafeMutableBytes { buf in
            if let ctx = CGContext(
                data: buf.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width,
                space: colorSpace,
                bitmapInfo: CGImageAlphaInfo.none.rawValue
            ) {
                ctx.interpolationQuality = .low
                ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            }
        }
        return bytes
    }
}

/// Clean-room ScreenCaptureKit live screen stream producing JPEG frames and change metadata.
public final class ScreenCaptureEngine: NSObject, SCStreamOutput, SCStreamDelegate {
    public var onFrame: ((Data, CapturedFrameMeta) -> Void)?
    public var onError: ((String) -> Void)?

    /// PIDs excluded from screen capture content and display tracking.
    /// Defaults to this process, preserving the old behavior. The Helper adds Electron window PIDs.
    public var excludedProcessIDs: Set<pid_t> = [ProcessInfo.processInfo.processIdentifier] {
        didSet {
            let ids = excludedProcessIDs
            Task { @MainActor [weak self] in
                self?.tracker.excludedProcessIDs =
                    ids.union([ProcessInfo.processInfo.processIdentifier])
            }
        }
    }

    public private(set) var latestFrameSize: CGSize = .zero
    public private(set) var activeDisplayId: CGDirectDisplayID = CGMainDisplayID()
    public private(set) var isCapturing: Bool = false
    public private(set) var permissionDenied: Bool = false
    /// When false, the 500 ms monitor task does not follow the frontmost
    /// window's display (used by the Spike capture probe to stay on the
    /// display it was explicitly asked to capture).
    public var followsFrontWindowDisplay: Bool = true

    private let sampleQueue = DispatchQueue(label: "ai.miniskydive.capture", qos: .userInitiated)
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
    private let diffEstimator = FrameDiffEstimator()

    private var stream: SCStream?
    private var currentFilter: SCContentFilter?
    private var currentConfiguration: SCStreamConfiguration?
    private var sequenceLock = NSLock()
    private var sequence: UInt32 = 0
    private var hasEmittedFirstFrame: Bool = false
    private var includeOwnWindows: Bool = false
    private var maxEdge: Int = 1280
    private var jpegQuality: CGFloat = 0.58
    private var lastEmitTime: CFAbsoluteTime = 0
    private let minIntervalSeconds: CFAbsoluteTime = 0.22 // up to ~4.5 FPS during motion

    public override init() {
        super.init()
    }

    /// Update capture max-edge resolution (`640...3840`) and JPEG quality (`30...95`) from backend config.
    public func updateCaptureQuality(maxEdge: Int, jpegQuality: Int) {
        let clampedEdge = max(640, min(3840, maxEdge))
        let clampedQ = CGFloat(max(30, min(95, jpegQuality))) / 100.0
        sequenceLock.lock()
        self.maxEdge = clampedEdge
        self.jpegQuality = clampedQ
        sequenceLock.unlock()
    }

    public func currentDisplays() -> [DisplayDescriptor] {
        let screens = NSScreen.screens
        if screens.isEmpty {
            let b = CGDisplayBounds(CGMainDisplayID())
            return [DisplayDescriptor(id: Int(CGMainDisplayID()), width: Int(b.width), height: Int(b.height), scale: 2.0)]
        }
        return screens.map { screen in
            let num = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.intValue ?? Int(CGMainDisplayID())
            return DisplayDescriptor(
                id: num,
                width: Int(screen.frame.width),
                height: Int(screen.frame.height),
                scale: Double(screen.backingScaleFactor)
            )
        }
    }

    public static func preferredActiveDisplayID() -> CGDirectDisplayID {
        let screens = NSScreen.screens
        if !screens.isEmpty {
            let mouse = NSEvent.mouseLocation
            if let underMouse = screens.first(where: { NSMouseInRect(mouse, $0.frame, false) }),
               let num = (underMouse.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value {
                return CGDirectDisplayID(num)
            }
            if let mainScreen = NSScreen.main,
               let num = (mainScreen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value {
                return CGDirectDisplayID(num)
            }
        }
        return CGMainDisplayID()
    }

    @MainActor var tracker = DisplayTracker()
    @MainActor private var monitor: Task<Void, Never>?
    @MainActor private var generation = 0
    @MainActor private var switching = false

    @MainActor
    public func start(includeOwnWindows: Bool = false) async {
        tracker.excludedProcessIDs =
            excludedProcessIDs.union([ProcessInfo.processInfo.processIdentifier])
        await start(display: tracker.currentDisplay(), includeOwnWindows: includeOwnWindows)
    }

    /// Effective PID exclusions for `SCContentFilter`.
    /// `includeOwnWindows` keeps the old semantics: capture everything (no PID
    /// exclusions). Display tracking still excludes the configured PIDs.
    static func effectiveExcludedProcessIDs(
        configured: Set<pid_t>,
        includeOwnWindows: Bool,
        ownPID: pid_t = ProcessInfo.processInfo.processIdentifier
    ) -> Set<pid_t> {
        if includeOwnWindows { return [] }
        var ids = configured
        ids.insert(ownPID)
        return ids
    }

    /// Applies a new PID exclusion list to both capture and display tracking.
    @MainActor
    public func setExcludedProcessIDs(_ ids: Set<pid_t>) {
        excludedProcessIDs = ids
        tracker.excludedProcessIDs =
            ids.union([ProcessInfo.processInfo.processIdentifier])
    }

    /// Spike B probe: the display the tracker would follow right now, using the
    /// currently configured PID exclusions (no capture is started).
    @MainActor
    public func probeTrackedDisplay() -> CGDirectDisplayID {
        tracker.currentDisplay()
    }

    @MainActor
    public func start(display preferredId: CGDirectDisplayID, includeOwnWindows: Bool) async {
        let token = generation + 1
        switching = true
        defer { if token == generation { switching = false } }
        self.includeOwnWindows = includeOwnWindows
        await stopStream()
        guard token == generation else { return }

        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard token == generation else { return }
            let mainId = CGMainDisplayID()
            guard let display = content.displays.first(where: { $0.displayID == preferredId })
                ?? content.displays.first(where: { $0.displayID == mainId })
                ?? content.displays.first else {
                isCapturing = false
                onError?("No active display available for capture")
                return
            }
            activeDisplayId = display.displayID
            latestFrameSize = .zero

            let myPid = ProcessInfo.processInfo.processIdentifier
            let captureExcludedPIDs = Self.effectiveExcludedProcessIDs(
                configured: excludedProcessIDs,
                includeOwnWindows: includeOwnWindows,
                ownPID: myPid
            )
            let excludedApps: [SCRunningApplication] =
                content.applications.filter { captureExcludedPIDs.contains($0.processID) }

            let filter = SCContentFilter(display: display, excludingApplications: excludedApps, exceptingWindows: [])
            let cfg = SCStreamConfiguration()

            let (outW, outH) = Self.scaledDimensions(
                width: display.width,
                height: display.height,
                maxEdge: maxEdge
            )
            cfg.width = outW
            cfg.height = outH
            cfg.pixelFormat = kCVPixelFormatType_32BGRA
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: 8)
            cfg.queueDepth = 3
            cfg.showsCursor = true

            sampleQueue.sync {
                diffEstimator.reset()
                hasEmittedFirstFrame = false
                lastEmitTime = 0
            }
            let scStream = SCStream(filter: filter, configuration: cfg, delegate: self)
            try scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: sampleQueue)
            try await scStream.startCapture()
            guard token == generation else {
                try? await scStream.stopCapture()
                return
            }
            sampleQueue.sync { self.stream = scStream }
            self.currentFilter = filter
            self.currentConfiguration = cfg
            self.isCapturing = true
            self.permissionDenied = false
            monitor = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
                    guard let self, self.isCapturing else { return }
                    if !self.followsFrontWindowDisplay { continue }
                    let next = self.tracker.currentDisplay()
                    if next != self.activeDisplayId {
                        Task {
                            guard self.generation == token else { return }
                            await self.start(display: next, includeOwnWindows: includeOwnWindows)
                        }
                        return
                    }
                }
            }
        } catch {
            guard token == generation else { return }
            self.isCapturing = false
            let nsErr = error as NSError
            if nsErr.code == -3801 || !CGPreflightScreenCaptureAccess() {
                self.permissionDenied = true
            }
            onError?("Screen capture start failed: \(error.localizedDescription)")
        }
    }

    @MainActor
    public func stop() async {
        tracker.reset()
        switching = false
        await stopStream()
    }

    @MainActor
    private func stopStream() async {
        generation += 1
        monitor?.cancel()
        monitor = nil
        isCapturing = false
        guard let existing = stream else { return }
        sampleQueue.sync { stream = nil }
        currentFilter = nil
        currentConfiguration = nil
        try? await existing.stopCapture()
    }

    private func nextSequence() -> UInt32 {
        sequenceLock.lock()
        defer { sequenceLock.unlock() }
        sequence &+= 1
        return sequence
    }

    /// Capture a single up-to-date screenshot on demand.
    ///
    /// The streaming path is throttled and change-gated (and may not emit at all while a frozen frame is
    /// static), which can leave post-action verification with a stale pre-action frame. This pull path
    /// always captures the current display so the runtime can confirm an action's real visual result.
    @MainActor
    public func captureFreshFrame() async -> (Data, CapturedFrameMeta)? {
        while switching {
            do { try await Task.sleep(for: .milliseconds(20)) } catch { return nil }
        }
        let preferredId = tracker.currentDisplay()
        if !isCapturing || preferredId != activeDisplayId {
            await start(display: preferredId, includeOwnWindows: includeOwnWindows)
        }
        guard let filter = currentFilter, let cfg = currentConfiguration else { return nil }
        let token = generation
        let image: CGImage
        do {
            image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
        } catch {
            onError?("On-demand screen capture failed: \(error.localizedDescription)")
            return nil
        }
        guard token == generation else { return nil }
        let w = image.width
        let h = image.height
        guard w > 0, h > 0, let jpegData = Self.encodeJPEG(image, quality: jpegQuality) else { return nil }
        let seq = nextSequence()
        latestFrameSize = CGSize(width: w, height: h)
        let meta = CapturedFrameMeta(
            sequence: seq,
            displayId: Int(activeDisplayId),
            width: w,
            height: h,
            changedRect: [0, 0, 0, 0],
            changeRatio: 0.0
        )
        return (jpegData, meta)
    }

    public static func scaledDimensions(width: Int, height: Int, maxEdge: Int) -> (Int, Int) {
        guard width > 0, height > 0 else { return (1280, 800) }
        let longest = max(width, height)
        if longest <= maxEdge {
            return (width & ~1, height & ~1)
        }
        let ratio = Double(maxEdge) / Double(longest)
        let w = max(2, Int(round(Double(width) * ratio)) & ~1)
        let h = max(2, Int(round(Double(height) * ratio)) & ~1)
        return (w, h)
    }

    public func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard stream === self.stream, type == .screen, sampleBuffer.isValid else { return }
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let statusRaw = attachments.first?[.status] as? Int,
           let status = SCFrameStatus(rawValue: statusRaw),
           status != .complete {
            return
        }
        let now = CFAbsoluteTimeGetCurrent()
        if (now - lastEmitTime) < minIntervalSeconds { return }

        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
        let rect = ciImage.extent
        guard rect.width > 0, rect.height > 0,
              let cgImage = ciContext.createCGImage(ciImage, from: rect) else {
            return
        }

        let w = cgImage.width
        let h = cgImage.height
        let metrics = diffEstimator.changedMetrics(for: cgImage, frameWidth: w, frameHeight: h)

        // Always emit the first frame; afterwards emit on genuine visual change (>=0.4% tiles) or 2.0s heartbeat
        let isFirst = !hasEmittedFirstFrame
        let hasChange = metrics.ratio >= 0.004
        if !isFirst && !hasChange && (now - lastEmitTime) < 2.0 {
            return
        }

        guard let jpegData = Self.encodeJPEG(cgImage, quality: jpegQuality) else { return }
        guard stream === self.stream else { return }
        lastEmitTime = now
        hasEmittedFirstFrame = true
        let seq = nextSequence()
        latestFrameSize = CGSize(width: w, height: h)

        let meta = CapturedFrameMeta(
            sequence: seq,
            displayId: Int(activeDisplayId),
            width: w,
            height: h,
            changedRect: hasChange ? metrics.rect : [0, 0, 0, 0],
            changeRatio: hasChange ? metrics.ratio : 0.0
        )
        onFrame?(jpegData, meta)
    }

    public func stream(_ stream: SCStream, didStopWithError error: Error) {
        onError?("Screen capture stopped: \(error.localizedDescription)")
    }

    private static func encodeJPEG(_ image: CGImage, quality: CGFloat) -> Data? {
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        let opts = [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
        CGImageDestinationAddImage(dest, image, opts)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return data as Data
    }
}
