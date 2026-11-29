import UIKit

struct Photo: Identifiable, Equatable, Sendable {
    let id = UUID()
    let jpeg: Data
    let preview: Data

    init?(from data: Data) {
        guard let image = UIImage(data: data) else { return nil }
        let longSide = max(image.size.width, image.size.height)
        let scale = min(1, 1600 / max(longSide, 1))
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let resized = UIGraphicsImageRenderer(size: size).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        guard let jpeg = resized.jpegData(compressionQuality: 0.7) else { return nil }
        self.jpeg = jpeg
        let thumbSide = Metrics.photoPreview
        let thumbScale = min(1, thumbSide / max(longSide, 1))
        let thumbSize = CGSize(width: image.size.width * thumbScale, height: image.size.height * thumbScale)
        preview = UIGraphicsImageRenderer(size: thumbSize).image { _ in image.draw(in: CGRect(origin: .zero, size: thumbSize)) }
            .jpegData(compressionQuality: 0.7) ?? jpeg
    }

    var wire: [String: Any] {
        ["media_type": "image/jpeg", "data": jpeg.base64EncodedString()]
    }
}
