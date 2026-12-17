import SwiftUI

// No init of its own: the memberwise init is internal, so there is no public init
public struct SampleChip: View {
    let title: String
    var selected = false

    public var body: some View {
        Text(title)
    }
}

public typealias SampleBadge = SampleTag
