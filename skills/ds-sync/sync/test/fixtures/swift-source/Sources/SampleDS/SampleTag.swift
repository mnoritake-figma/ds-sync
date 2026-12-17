import SwiftUI

/// The API test/swift-code.mjs expects (written out there as the expected result).
public struct SampleTag: View {
    public enum SchemeValue: String, CaseIterable {
        case `brand` = "Brand"
        case `neutral` = "Neutral"
        case `positive` = "Positive", `danger` = "Danger"
        case `warning` = "Warning"
    }
    public typealias StateValue = TagState
    public enum VariantValue {
        case primary
        case secondary
        case custom(String)
    }

    private let label: String
    private let action: () -> Void

    public init(
        removable: Bool = true,
        label: String,
        scheme s: SchemeValue = .brand,
        state: StateValue? = nil,
        variant: SampleTag.VariantValue = .primary,
        children: AnyView = AnyView(EmptyView()),
        textContent: [String] = [],
        action: @escaping () -> Void = {}
    ) {
        self.label = label
        self.action = action
    }

    // Not public: not part of the API
    init(internalOnly: Int) {
        self.label = ""
        self.action = {}
    }

    public var body: some View {
        Text(label)
    }
}

#Preview {
    SampleTag(label: "Tag")
}
