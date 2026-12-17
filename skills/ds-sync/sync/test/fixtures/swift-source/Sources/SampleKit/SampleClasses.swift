import UIKit

class SampleBaseControl {
    init(title: String, style: SampleSize = .medium) {}
    convenience init() { self.init(title: "") }
}

// No designated init of its own: inherits the superclass's designated inits
final class SampleSubControl: SampleBaseControl {
    var extra = 0
}

// The superclass is in another module: inherited inits cannot be read
final class SampleUIKitControl: UIControl {
    var extra = 0
}

protocol SampleStyleable {
    init(plain: Bool)
}

extension SampleStyleable {
    init(style: SampleSize) {
        self.init(plain: style == .small)
    }
}

// An init from an extension of a protocol it conforms to
struct SampleStyled: SampleStyleable {
    init(plain: Bool) {}
}

typealias SampleExternalAlias = UIColor
