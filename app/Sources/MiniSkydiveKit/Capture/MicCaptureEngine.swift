import AVFoundation
import Foundation

/// Clean-room AVAudioEngine microphone streamer outputting 24 kHz mono PCM16 chunks
/// with macOS hardware Acoustic Echo Cancellation (AEC), automatic raw-mic fallback
/// when virtual audio devices silence VoiceProcessingIO, and route-change auto-recovery.
public final class MicCaptureEngine {
    public var onPCMChunk: ((Data, Float) -> Void)?
    public var onError: ((String) -> Void)?

    public private(set) var isRunning: Bool = false
    public var isMuted: Bool = false
    public var echoCancellation: Bool = true
    public private(set) var voiceProcessingActive: Bool = false
    public private(set) var isDeliveringZeroSilence: Bool = false

    // Keep full duplex with VoiceProcessingIO. On raw input, block speaker output and its tail.
    private let playbackLock = NSLock()
    private var quietUntil: TimeInterval = 0

    public func setSpeechPlaying(_ playing: Bool) {
        playbackLock.withLock {
            quietUntil = playing ? .infinity : ProcessInfo.processInfo.systemUptime + 0.25
        }
    }

    var suppressPlaybackEcho: Bool {
        !voiceProcessingActive && playbackLock.withLock { ProcessInfo.processInfo.systemUptime < quietUntil }
    }

    private var engine = AVAudioEngine()
    private let targetFormat: AVAudioFormat
    private var converter: AVAudioConverter?
    private var monoSourceFormat: AVAudioFormat?
    private var activeInputFormat: AVAudioFormat?
    private var isRequestingPermission: Bool = false
    private var consecutiveZeroBuffers: Int = 0
    private var aecDisabledByFallback: Bool = false
    private var configChangeObserver: NSObjectProtocol?
    private var lastEngineStartAt: TimeInterval = 0
    private var recentRouteChangeTimestamps: [TimeInterval] = []
    private var restartGeneration: UInt64 = 0
    private var isRestartScheduled: Bool = false
    private var isStarting: Bool = false
    private var desiredRunning: Bool = false
    private var tapInstalled: Bool = false
    private let lock = NSLock()
    /// Serializes blocking CoreAudio / VoiceProcessingIO operations off the main thread
    /// so control-v1 requests like `live.set` never stall `@MainActor`.
    private let lifecycleQueue = DispatchQueue(label: "ai.miniskydive.mic.lifecycle", qos: .userInitiated)

    public var isRestarting: Bool {
        lock.lock()
        defer { lock.unlock() }
        return isRestartScheduled || isStarting
    }

    public init() {
        self.targetFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 24_000,
            channels: 1,
            interleaved: true
        )!
    }

    deinit {
        if let obs = configChangeObserver {
            NotificationCenter.default.removeObserver(obs)
        }
    }

    public func start() {
        lock.lock()
        if desiredRunning && (isRunning || isStarting || isRestartScheduled) {
            lock.unlock()
            return
        }

        let status = AVCaptureDevice.authorizationStatus(for: .audio)
        switch status {
        case .denied, .restricted:
            desiredRunning = false
            lock.unlock()
            onError?("Microphone permission denied — enable MiniSkydive in System Settings → Privacy & Security → Microphone")
            return
        case .notDetermined:
            desiredRunning = true
            if isRequestingPermission {
                lock.unlock()
                return
            }
            isRequestingPermission = true
            lock.unlock()
            AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
                guard let self else { return }
                self.lock.lock()
                self.isRequestingPermission = false
                let stillWanted = self.desiredRunning
                self.lock.unlock()
                if granted && stillWanted {
                    self.start()
                } else if !granted {
                    self.lock.lock()
                    self.desiredRunning = false
                    self.lock.unlock()
                    self.onError?("Microphone permission denied — enable MiniSkydive in System Settings → Privacy & Security → Microphone")
                }
            }
            return
        case .authorized:
            break
        @unknown default:
            break
        }

        desiredRunning = true
        if isRunning || isStarting || isRestartScheduled {
            lock.unlock()
            return
        }
        isStarting = true
        let useAECInitial = echoCancellation && !aecDisabledByFallback
        lock.unlock()

        lifecycleQueue.async { [weak self] in
            guard let self else { return }
            self.lock.lock()
            let shouldStart = self.desiredRunning && !self.isRunning && !self.isRestartScheduled
            let useAEC = self.echoCancellation && !self.aecDisabledByFallback && useAECInitial
            if !shouldStart {
                self.isStarting = false
                self.lock.unlock()
                return
            }
            self.lock.unlock()

            var started = self.startEngineOnQueue(useAEC: useAEC)
            if !started && useAEC {
                self.lock.lock()
                let stillWanted = self.desiredRunning
                if stillWanted { self.aecDisabledByFallback = true }
                self.lock.unlock()
                if stillWanted {
                    NSLog("MiniSkydive: Retrying microphone capture without VoiceProcessingIO")
                    started = self.startEngineOnQueue(useAEC: false)
                }
            }

            self.lock.lock()
            self.isStarting = false
            self.isRunning = started
            let shouldStopNow = started && !self.desiredRunning
            let stillWanted = self.desiredRunning
            self.lock.unlock()

            if shouldStopNow {
                self.stopEngineOnQueue()
                self.lock.lock()
                self.isRunning = false
                self.lock.unlock()
            } else if !started && stillWanted {
                self.onError?("Microphone engine failed to start — check System Settings → Sound → Input")
            }
        }
    }

    private func startEngineOnQueue(useAEC: Bool) -> Bool {
        lock.lock()
        let oldObs = configChangeObserver
        configChangeObserver = nil
        isRestartScheduled = false
        lock.unlock()
        if let obs = oldObs {
            NotificationCenter.default.removeObserver(obs)
        }
        let inputNode = engine.inputNode
        if tapInstalled {
            inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
        if engine.isRunning {
            engine.stop()
        }
        // Disable VoiceProcessingIO when switching to raw mic, and REUSE `self.engine`
        // rather than reallocating a new AVAudioEngine — deallocating a VoiceProcessingIO AVAudioEngine
        // on macOS with USB/virtual audio devices can throw an uncatchable ObjC NSException in
        // AUGraphNodeIOV3::DeallocateInputBlock() (Issue #21).
        if !useAEC && inputNode.isVoiceProcessingEnabled {
            do {
                try inputNode.setVoiceProcessingEnabled(false)
            } catch {
                NSLog("MiniSkydive: Warning disabling VoiceProcessingIO (%@)", error.localizedDescription)
            }
        }

        self.converter = nil
        self.monoSourceFormat = nil
        self.activeInputFormat = nil
        self.voiceProcessingActive = false
        self.consecutiveZeroBuffers = 0
        self.isDeliveringZeroSilence = false

        if useAEC {
            do {
                if !inputNode.isVoiceProcessingEnabled {
                    try inputNode.setVoiceProcessingEnabled(true)
                }
                inputNode.isVoiceProcessingBypassed = false
                inputNode.isVoiceProcessingAGCEnabled = true
                inputNode.voiceProcessingOtherAudioDuckingConfiguration = AVAudioVoiceProcessingOtherAudioDuckingConfiguration(
                    enableAdvancedDucking: false,
                    duckingLevel: .min
                )
                voiceProcessingActive = true
            } catch {
                voiceProcessingActive = false
                NSLog("MiniSkydive: VoiceProcessing AEC unavailable (%@); using raw mic", error.localizedDescription)
            }
        }

        let hwFormat = inputNode.outputFormat(forBus: 0)
        let tapFormat: AVAudioFormat? = (hwFormat.sampleRate > 0 && hwFormat.channelCount > 0) ? hwFormat : nil
        if let tf = tapFormat {
            configureConverter(for: tf)
        }

        let tapBufferFrames = AVAudioFrameCount(max(512, Int((tapFormat?.sampleRate ?? 48_000) * 0.04)))
        inputNode.installTap(onBus: 0, bufferSize: tapBufferFrames, format: tapFormat) { [weak self] buffer, _ in
            self?.processInputBuffer(buffer)
        }
        tapInstalled = true

        do {
            if voiceProcessingActive {
                // VoiceProcessingIO needs a clocked downlink even for capture-only use.
                // Accessing the lazy mixer connects it to output without routing mic audio there.
                _ = engine.mainMixerNode
            }
            engine.prepare()
            try engine.start()
            let now = ProcessInfo.processInfo.systemUptime
            let obs = NotificationCenter.default.addObserver(
                forName: .AVAudioEngineConfigurationChange,
                object: engine,
                queue: .main
            ) { [weak self] _ in
                self?.handleAudioRouteChange()
            }
            lock.lock()
            lastEngineStartAt = now
            configChangeObserver = obs
            lock.unlock()
            return true
        } catch {
            inputNode.removeTap(onBus: 0)
            tapInstalled = false
            engine.stop()
            return false
        }
    }

    private func stopEngineOnQueue() {
        lock.lock()
        let oldObs = configChangeObserver
        configChangeObserver = nil
        lock.unlock()
        if let obs = oldObs {
            NotificationCenter.default.removeObserver(obs)
        }
        if tapInstalled {
            engine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
        if engine.isRunning {
            engine.stop()
        }
    }

    private func handleAudioRouteChange() {
        lock.lock()
        guard desiredRunning, isRunning else {
            lock.unlock()
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        // Ignore immediate self-triggered configuration-change notifications fired right as the engine starts
        if (now - lastEngineStartAt) < 0.75 {
            lock.unlock()
            return
        }
        recentRouteChangeTimestamps = recentRouteChangeTimestamps.filter { (now - $0) <= 8.0 }
        recentRouteChangeTimestamps.append(now)

        if voiceProcessingActive && !aecDisabledByFallback && recentRouteChangeTimestamps.count >= 2 {
            NSLog("MiniSkydive: Repeated audio configuration changes with VoiceProcessingIO; falling back to raw microphone")
            aecDisabledByFallback = true
            recentRouteChangeTimestamps.removeAll()
        }

        let delay: TimeInterval = recentRouteChangeTimestamps.count >= 4 ? 2.0 : 0.40
        restartGeneration &+= 1
        let gen = restartGeneration
        isRestartScheduled = true
        isRunning = false
        let oldObs = configChangeObserver
        configChangeObserver = nil
        lock.unlock()

        if let obs = oldObs {
            NotificationCenter.default.removeObserver(obs)
        }
        lifecycleQueue.async { [weak self] in
            self?.stopEngineOnQueue()
        }

        NSLog("MiniSkydive: Audio hardware configuration changed; restarting microphone stream in %.2fs", delay)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self else { return }
            self.lock.lock()
            let shouldProceed = self.desiredRunning && self.isRestartScheduled && (self.restartGeneration == gen)
            if shouldProceed { self.isRestartScheduled = false }
            self.lock.unlock()
            if shouldProceed {
                self.start()
            }
        }
    }

    private func fallbackToRawMic() {
        lifecycleQueue.async { [weak self] in
            guard let self else { return }
            self.lock.lock()
            guard self.desiredRunning, self.isRunning, self.voiceProcessingActive, !self.aecDisabledByFallback else {
                self.lock.unlock()
                return
            }
            NSLog("MiniSkydive: VoiceProcessingIO delivered silent zeros; switching automatically to raw microphone")
            self.aecDisabledByFallback = true
            self.isRunning = false
            self.isStarting = true
            self.lock.unlock()

            let started = self.startEngineOnQueue(useAEC: false)

            self.lock.lock()
            self.isStarting = false
            self.isRunning = started
            let shouldStopNow = started && !self.desiredRunning
            self.lock.unlock()

            if shouldStopNow {
                self.stopEngineOnQueue()
                self.lock.lock()
                self.isRunning = false
                self.lock.unlock()
            }
        }
    }

    public func stop() {
        lock.lock()
        desiredRunning = false
        isStarting = false
        restartGeneration &+= 1
        isRestartScheduled = false
        let oldObs = configChangeObserver
        configChangeObserver = nil
        lock.unlock()
        if let obs = oldObs {
            NotificationCenter.default.removeObserver(obs)
        }
        lifecycleQueue.async { [weak self] in
            guard let self else { return }
            self.lock.lock()
            let stillStopped = !self.desiredRunning
            self.lock.unlock()
            guard stillStopped else { return }
            self.stopEngineOnQueue()
            self.lock.lock()
            self.isRunning = false
            self.lock.unlock()
        }
    }

    private func configureConverter(for input: AVAudioFormat) {
        // Apple Silicon VoiceProcessingIO and multi-channel audio interfaces expose >1 deinterleaved
        // Float32 channels without a channel layout; extract the active mono channel first.
        if input.channelCount > 1,
           input.commonFormat == .pcmFormatFloat32,
           !input.isInterleaved,
           let mono = AVAudioFormat(standardFormatWithSampleRate: input.sampleRate, channels: 1),
           let conv = AVAudioConverter(from: mono, to: targetFormat) {
            activeInputFormat = input
            monoSourceFormat = mono
            converter = conv
            return
        }
        if let conv = AVAudioConverter(from: input, to: targetFormat) {
            if input.channelCount > 1 {
                conv.channelMap = [0]
            }
            activeInputFormat = input
            monoSourceFormat = nil
            converter = conv
        }
    }

    private func processInputBuffer(_ inputBuffer: AVAudioPCMBuffer) {
        guard !isMuted, !suppressPlaybackEcho else {
            onPCMChunk?(Data(), 0)
            return
        }
        if converter == nil || activeInputFormat != inputBuffer.format {
            configureConverter(for: inputBuffer.format)
        }
        guard let converter else { return }

        var source = inputBuffer
        if let monoFmt = monoSourceFormat,
           let src = inputBuffer.floatChannelData,
           inputBuffer.frameLength > 0,
           let monoBuf = AVAudioPCMBuffer(pcmFormat: monoFmt, frameCapacity: inputBuffer.frameLength),
           let dst = monoBuf.floatChannelData {
            monoBuf.frameLength = inputBuffer.frameLength
            let chCount = Int(inputBuffer.format.channelCount)
            let frameLen = Int(inputBuffer.frameLength)
            // Pick channel 0 when active, or automatically select the loudest non-zero channel
            var bestCh = 0
            var bestPeak: Float = 0
            let probeCount = min(frameLen, 128)
            for c in 0..<max(1, chCount) {
                var peak: Float = 0
                for i in 0..<probeCount {
                    let v = abs(src[c][i])
                    if v > peak { peak = v }
                }
                if peak > bestPeak {
                    bestPeak = peak
                    bestCh = c
                    if c == 0 && peak > 1e-5 { break }
                }
            }
            memcpy(dst[0], src[bestCh], frameLen * MemoryLayout<Float>.size)
            source = monoBuf
        }

        let ratio = targetFormat.sampleRate / max(1.0, source.format.sampleRate)
        let capacity = AVAudioFrameCount(max(256, Int(ceil(Double(source.frameLength) * ratio)) + 64))
        guard let outBuffer = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }

        var supplied = false
        var convError: NSError?
        let status = converter.convert(to: outBuffer, error: &convError) { _, outStatus in
            if supplied {
                outStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            outStatus.pointee = .haveData
            return source
        }

        guard status != .error, convError == nil, outBuffer.frameLength > 0,
              let channelPtr = outBuffer.int16ChannelData?[0] else {
            return
        }

        let sampleCount = Int(outBuffer.frameLength)
        let byteCount = sampleCount * MemoryLayout<Int16>.size
        let pcmData = Data(bytes: channelPtr, count: byteCount)

        var sumSq: Double = 0
        for i in 0..<sampleCount {
            let s = Double(channelPtr[i]) / 32768.0
            sumSq += s * s
        }
        if sumSq == 0 {
            consecutiveZeroBuffers += 1
            if voiceProcessingActive && !aecDisabledByFallback && consecutiveZeroBuffers == 35 {
                // Virtual audio drivers (ToDesk/Sunlogin/Tencent Meeting/HDMI) can zero out VoiceProcessingIO;
                // automatically switch to raw mic capture instead of staying silent!
                fallbackToRawMic()
                return
            }
            if consecutiveZeroBuffers == 75 {
                isDeliveringZeroSilence = true
                NSLog("MiniSkydive: Microphone input delivered 75 consecutive silent buffers (check System Settings -> Sound -> Input)")
            }
        } else {
            consecutiveZeroBuffers = 0
            if isDeliveringZeroSilence {
                isDeliveringZeroSilence = false
            }
        }
        let rms = sqrt(sumSq / Double(max(1, sampleCount)))
        // Boost gently into visual 0...1 range
        let visualLevel = Float(min(1.0, rms * 6.5))

        onPCMChunk?(pcmData, visualLevel)
    }
}
