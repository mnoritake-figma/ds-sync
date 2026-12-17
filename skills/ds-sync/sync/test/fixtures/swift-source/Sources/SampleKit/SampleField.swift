import SwiftUI

// Read with minimumAccessLevel "internal": an app's own components that are not public.
struct SampleField: View {
    let title: String
    var placeholder: String = ""
    var count: Int?
    let fixed = 1
    @Binding var text: String
    @Environment(\.colorScheme) var colorScheme
    @State var focused: Bool = false
    static var shared = 0
    var doubled: Int { (count ?? 0) * 2 }
    var observed: Int = 0 {
        didSet {}
    }

    var body: some View {
        TextField(placeholder, text: $text)
    }
}

// An init in an extension keeps the memberwise init
extension SampleField {
    init(title: String) {
        self.init(title: title, text: .constant(""))
    }
}

// An init of its own (even a private one) removes the memberwise init
struct SampleCard: View {
    var title: String
    var size: SampleSize = .medium
    init(heading title: String, size: SampleSize = .medium) {
        self.title = title
        self.size = size
    }
    var body: some View { Text(title) }
}

enum SampleSize: String {
    case small, medium, large
}

// A private stored property without an initial value makes the memberwise init private
struct SampleSecret: View {
    var title: String
    private var hidden: Int
    var body: some View { Text(title) }
}

// A private property wrapper with an initial value is left out of the memberwise init
// and does not lower its access level
struct SampleStateView: View {
    let title: String
    @State private var on = false
    var body: some View { Text(title) }
}

// An initialized private var: whether it lowers the memberwise init depends on the Swift version
struct SampleInitializedPrivate: View {
    let title: String
    private var count = 0
    var body: some View { Text(title) }
}

// An initialized private let is not a parameter and does not lower the access level
struct SampleInitializedPrivateLet: View {
    let title: String
    private let id = 1
    var body: some View { Text(title) }
}

// A private optional var is initialized (nil): the same as `private var count = 0`
struct SampleOptionalPrivate: View {
    let title: String
    private var note: String?
    var body: some View { Text(title) }
}
