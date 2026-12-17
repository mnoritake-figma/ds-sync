import SwiftUI

// An init in an extension, in another file
public extension SampleTag {
    init(_ label: String, size: Int = 1) {
        self.init(label: label)
    }
}
