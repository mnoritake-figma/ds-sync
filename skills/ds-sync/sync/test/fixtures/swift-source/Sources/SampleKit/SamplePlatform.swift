import SwiftUI

// Both branches of #if are candidates
struct SamplePlatformButton: View {
    #if os(iOS)
    init(title: String, haptic: Bool = true) {}
    #else
    init(title: String, hover: SampleHover) {}
    #endif
    var body: some View { EmptyView() }
}

enum SampleHover {
    #if os(macOS)
    case pointer
    #endif
    case none
}

// Stored properties inside #if: the memberwise init cannot be told
struct SampleConditionalStored: View {
    var title: String
    #if os(iOS)
    var haptic: Bool
    #endif
    var body: some View { EmptyView() }
}

// An attached macro may add inits: not judged
@SampleInit
struct SampleMacroView: View {
    var title: String
    var body: some View { EmptyView() }
}
