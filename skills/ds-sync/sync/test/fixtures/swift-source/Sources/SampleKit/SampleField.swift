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

// A private stored property makes the memberwise init private
struct SampleSecret: View {
    var title: String
    private var hidden = 0
    var body: some View { Text(title) }
}
