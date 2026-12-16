import AVFoundation
import Foundation

// Convert the device's native sample rate once. The engine can deliver many
// milliseconds in one callback; a separate clock paces the actual wire packets.
final class DuplexAudio {
    enum Failure: Error { case device, format }
    private var engine = AVAudioEngine()
    private var speaker = AVAudioPlayerNode()
    private let output = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
    private let queue = DispatchQueue(label: "realtime.pcm")
    private var fifo = Data()
    private var timer: DispatchSourceTimer?
    private var installed = false
    private var running = false
    private var pending = 0
    private var generation = 0

    private(set) var voiceProcessing = false
    private(set) var processingError: Int?

    func prepare() throws {
        do {
            try start(processing: true)
            voiceProcessing = true
        } catch {
            // A failed VoiceProcessingIO graph cannot be restarted reliably.
            // Build a fresh duplex graph with the device's native I/O unit.
            processingError = (error as NSError).code
            stop()
            engine = AVAudioEngine()
            speaker = AVAudioPlayerNode()
            try start(processing: false)
            voiceProcessing = false
        }
    }

    private func start(processing: Bool) throws {
        let input = engine.inputNode
        if processing { try input.setVoiceProcessingEnabled(true) }
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw Failure.device }
        guard let pcm = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000,
                                     channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: format, to: pcm) else { throw Failure.format }
        converter.primeMethod = .none
        engine.attach(speaker)
        engine.connect(speaker, to: engine.mainMixerNode, format: output)
        input.installTap(onBus: 0, bufferSize: 960, format: format) { [weak self] buffer, _ in
            guard let self else { return }
            let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * 16000 / format.sampleRate)) + 32
            guard let result = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: capacity) else { return }
            var consumed = false
            var error: NSError?
            let status = converter.convert(to: result, error: &error) { _, state in
                if consumed { state.pointee = .noDataNow; return nil }
                consumed = true
                state.pointee = .haveData
                return buffer
            }
            guard status != .error, let channels = result.int16ChannelData else {
                DispatchQueue.main.async { send(["event": "audioError"]) }
                return
            }
            let bytes = Data(bytes: channels[0], count: Int(result.frameLength) * 2)
            self.queue.async { [weak self] in
                guard let self, self.running else { return }
                self.fifo.append(bytes)
                if self.fifo.count > 16000 {
                    self.fifo.removeAll()
                    send(["event": "audioError"])
                }
            }
        }
        installed = true
        try engine.start()
    }

    func begin() {
        queue.async {
            guard !self.running else { return }
            self.running = true
            let source = DispatchSource.makeTimerSource(queue: self.queue)
            source.schedule(deadline: .now() + .milliseconds(120), repeating: .milliseconds(20), leeway: .milliseconds(2))
            source.setEventHandler { [weak self] in
                guard let self, self.running else { return }
                let n = min(self.fifo.count, 640)
                var block = Data(self.fifo.prefix(n))
                self.fifo.removeFirst(n)
                if n < 640 { block.append(Data(count: 640 - n)) }
                send(["event": "pcm", "data": block.base64EncodedString()])
            }
            self.timer = source
            source.resume()
        }
    }

    func play(_ base64: String) {
        guard let data = Data(base64Encoded: base64), data.count > 0, data.count % 2 == 0 else { return }
        let n = data.count / 2
        guard pending + n <= 24000 * 12,
              let buffer = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: AVAudioFrameCount(n)),
              let dest = buffer.floatChannelData?[0] else { return }
        buffer.frameLength = AVAudioFrameCount(n)
        data.withUnsafeBytes { raw in
            for i in 0..<n {
                dest[i] = Float(raw.loadUnaligned(fromByteOffset: 2 * i, as: Int16.self)) / 32768
            }
        }
        pending += n
        let id = generation
        speaker.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.generation == id else { return }
                self.pending -= n
            }
        }
        if !speaker.isPlaying { speaker.play() }
    }

    func flush() {
        generation += 1
        pending = 0
        if speaker.isPlaying { speaker.stop() }
    }

    func stop() {
        queue.sync {
            running = false
            timer?.cancel()
            timer = nil
            fifo.removeAll()
        }
        flush()
        if installed { engine.inputNode.removeTap(onBus: 0); installed = false }
        engine.stop()
    }
}
