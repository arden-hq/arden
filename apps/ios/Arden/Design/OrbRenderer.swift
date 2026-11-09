import Metal
import QuartzCore

@MainActor
final class OrbRenderer {
    static let shared = OrbRenderer()

    let device: MTLDevice
    private let queue: MTLCommandQueue
    private var pipeline: MTLRenderPipelineState?
    static let format = MTLPixelFormat.bgra8Unorm

    private static var options: MTLCompileOptions {
        let options = MTLCompileOptions()
        options.mathMode = .fast
        return options
    }

    private init() {
        device = MTLCreateSystemDefaultDevice()!
        queue = device.makeCommandQueue()!
    }

    func warm() { _ = state() }

    private func state() -> MTLRenderPipelineState? {
        if let pipeline { return pipeline }
        guard
            let library = try? device.makeLibrary(source: CausticShader.source, options: Self.options),
            let vertex = library.makeFunction(name: "causticVertex"),
            let fragment = library.makeFunction(name: "causticFragment")
        else { return nil }
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = vertex
        descriptor.fragmentFunction = fragment
        descriptor.colorAttachments[0].pixelFormat = Self.format
        pipeline = try? device.makeRenderPipelineState(descriptor: descriptor)
        return pipeline
    }

    private func encode(_ params: [Float], into texture: MTLTexture, in buffer: MTLCommandBuffer) {
        guard let pipeline = state() else { return }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = texture
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        pass.colorAttachments[0].storeAction = .store
        guard let encoder = buffer.makeRenderCommandEncoder(descriptor: pass) else { return }
        encoder.setRenderPipelineState(pipeline)
        params.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 0) }
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
    }

    func draw(_ frame: OrbFrame, into layer: CAMetalLayer) {
        layer.device = device
        layer.pixelFormat = Self.format
        layer.framebufferOnly = true
        layer.isOpaque = false
        layer.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
        let side = CGFloat(frame.px)
        if layer.drawableSize.width != side || layer.drawableSize.height != side {
            layer.drawableSize = CGSize(width: side, height: side)
        }
        guard let drawable = layer.nextDrawable(), let buffer = queue.makeCommandBuffer() else { return }
        encode(frame.params, into: drawable.texture, in: buffer)
        buffer.present(drawable)
        buffer.commit()
    }

    func pixels(_ frame: OrbFrame) -> [UInt8] {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: Self.format, width: frame.px, height: frame.px, mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead]
        descriptor.storageMode = .shared
        guard let texture = device.makeTexture(descriptor: descriptor), let buffer = queue.makeCommandBuffer() else { return [] }
        encode(frame.params, into: texture, in: buffer)
        buffer.commit()
        buffer.waitUntilCompleted()
        var bytes = [UInt8](repeating: 0, count: frame.px * frame.px * 4)
        texture.getBytes(&bytes, bytesPerRow: frame.px * 4, from: MTLRegionMake2D(0, 0, frame.px, frame.px), mipmapLevel: 0)
        return bytes
    }
}
