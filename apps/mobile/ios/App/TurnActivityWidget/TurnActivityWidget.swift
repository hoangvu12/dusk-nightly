import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

@main
struct TurnActivityWidgets: WidgetBundle {
    var body: some Widget { TurnActivityWidget() }
}

/// The dusk palette (the app's Dusk look) and each bot colour as the app paints it.
private enum Palette {
    static let ground = Color(hex: 0x0C0B0E)
    static let raised = Color(hex: 0x2B2630)
    static let ink = Color(hex: 0xF4EFF6)
    static let secondary = Color(hex: 0xB9AFBD)
    static let accent = Color(hex: 0x765683)
    static let accentText = Color(hex: 0xC49BD2)
    static let success = Color(hex: 0x6FAD83)

    static func bot(_ name: String) -> Color {
        let colors: [String: UInt32] = [
            "green": 0x10A760, "blue": 0x286EF9, "red": 0xEF3A3F, "orange": 0xFB7C01, "purple": 0x894EF0, "cyan": 0x04A2ED,
            "pink": 0xF12B93, "yellow": 0xE5A915, "teal": 0x26CB96, "coral": 0xF75E51, "brown": 0xA8672F, "silver": 0xA3AAB3,
            "chrome": 0xB3BAC4, "plum": 0x8A5AA6, "lavender": 0x9078C0, "indigo": 0x5B58F0, "lime": 0x7AC70F, "grey": 0x786C90,
        ]
        return Color(hex: colors[name] ?? 0x894EF0)
    }
}

private extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

/// The bot's tako at rest, in its colour with white eyes, drawn in the app's 80 unit box.
struct MascotView: View {
    let color: String
    let size: CGFloat

    private static let tako: Path = {
        var path = Path()
        path.move(to: CGPoint(x: 34, y: 22))
        for (control, end) in [(25.5, 17.0), (8.5, 0.0), (-8.5, -17.0), (-25.5, -34.0)] {
            path.addQuadCurve(to: CGPoint(x: end, y: 22), control: CGPoint(x: control, y: 34))
        }
        path.addCurve(to: CGPoint(x: 0, y: -31), control1: CGPoint(x: -41, y: -8), control2: CGPoint(x: -25, y: -31))
        path.addCurve(to: CGPoint(x: 34, y: 22), control1: CGPoint(x: 25, y: -31), control2: CGPoint(x: 41, y: -8))
        path.closeSubpath()
        for side in [-1.0, 1.0] {
            let ear = Path(ellipseIn: CGRect(x: -13.5, y: -8.5, width: 27, height: 17))
                .applying(CGAffineTransform(rotationAngle: -side * 32 * .pi / 180))
                .applying(CGAffineTransform(translationX: side * 25, y: -25))
            path.addPath(ear)
        }
        return path
    }()

    private static let eyes: Path = {
        var path = Path()
        for side in [-1.0, 1.0] {
            path.addRoundedRect(in: CGRect(x: side * 11.5 - 3.5, y: -10, width: 7, height: 16), cornerSize: CGSize(width: 3.5, height: 3.5))
        }
        return path
    }()

    var body: some View {
        Canvas { context, canvas in
            let scale = min(canvas.width, canvas.height) / 80
            context.concatenate(CGAffineTransform(scaleX: scale, y: scale).translatedBy(x: 40, y: 43))
            context.fill(Self.tako, with: .color(Palette.bot(color)))
            context.fill(Self.eyes, with: .color(.white))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

private extension DuskTurnAttributes.ContentState {
    var needsYou: Bool { phase == "needs-you" }

    /// the compact island's word
    var shortWord: String {
        switch phase {
        case "needs-you": return "Needs you"
        case "done": return "Done"
        case "stopped": return "Stopped"
        default:
            switch step {
            case "web": return "Searching"
            case "read", "fetch": return "Reading"
            case "write": return "Writing"
            case "edit": return "Editing"
            case "command": return "Running"
            case "search": return "Looking"
            case "tool": return "Working"
            default: return "Thinking"
            }
        }
    }

    /// the expanded island's and the lock screen's line
    var longWord: String {
        switch phase {
        case "needs-you": return ask?.kind == "approve" ? "Wants your approval" : "Has a question for you"
        case "done": return "Done"
        case "stopped": return "Didn't finish"
        default:
            switch step {
            case "web": return "Searching the web"
            case "read": return "Reading a file"
            case "fetch": return "Reading a page"
            case "write": return "Writing a file"
            case "edit": return "Editing a file"
            case "command": return "Running a command"
            case "search": return "Searching"
            case "tool": return "Working"
            default: return "Thinking"
            }
        }
    }

    var stepLine: String? { steps > 0 ? (steps == 1 ? "1 step" : "\(steps) steps") : nil }
}

private func chatURL(_ attributes: DuskTurnAttributes) -> URL? {
    var parts = URLComponents()
    parts.scheme = "duskbot"
    parts.host = "open"
    parts.queryItems = [URLQueryItem(name: "bot", value: attributes.botId)]
        + (attributes.groupId.map { [URLQueryItem(name: "group", value: $0)] } ?? [])
        + [URLQueryItem(name: "thread", value: attributes.threadId)]
    return parts.url
}

/// Approve runs the intent (Face ID, then the app opens and approves); Answer opens the question.
struct AskButton: View {
    let attributes: DuskTurnAttributes
    let ask: DuskTurnAttributes.Ask

    var body: some View {
        if ask.kind == "approve" {
            Button(intent: ApproveAskIntent(requestId: ask.requestId, threadId: attributes.threadId, botId: attributes.botId, groupId: attributes.groupId)) {
                label("Approve", symbol: "checkmark")
            }
            .buttonStyle(.plain)
        } else if let url = chatURL(attributes) {
            Link(destination: url) { label("Answer", symbol: "text.bubble") }
        }
    }

    private func label(_ title: String, symbol: String) -> some View {
        Label(title, systemImage: symbol)
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(Palette.accent, in: Capsule())
    }
}

/// Ends this thread's activity now. The glyph stays small; the tap area reaches 44pt without growing the layout.
struct CloseButton: View {
    let attributes: DuskTurnAttributes

    var body: some View {
        Button(intent: CloseTurnActivityIntent(threadId: attributes.threadId)) {
            Image(systemName: "xmark")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(Palette.secondary)
                .frame(width: 26, height: 26)
                .background(Palette.raised, in: Circle())
                .padding(9)
                .contentShape(Rectangle())
                .padding(-9)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Close")
    }
}

struct Elapsed: View {
    let state: DuskTurnAttributes.ContentState

    var body: some View {
        Group {
            if state.ended {
                Image(systemName: state.phase == "done" ? "checkmark.circle.fill" : "xmark.circle.fill")
                    .foregroundStyle(state.phase == "done" ? Palette.success : Palette.secondary)
                    .accessibilityLabel(state.phase == "done" ? "Done" : "Didn't finish")
            } else {
                Text(timerInterval: state.started...Date.distantFuture, countsDown: false)
                    .monospacedDigit()
                    .multilineTextAlignment(.trailing)
            }
        }
        .font(.system(size: 14, weight: .medium))
        .foregroundStyle(Palette.secondary)
    }
}

struct TurnLockScreen: View {
    let attributes: DuskTurnAttributes
    let state: DuskTurnAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                MascotView(color: attributes.color, size: 40)
                VStack(alignment: .leading, spacing: 2) {
                    Text(attributes.botName).font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                    Text(detail).font(.system(size: 14)).foregroundStyle(state.needsYou ? Palette.accentText : Palette.secondary).lineLimit(2)
                }
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 2) {
                    Elapsed(state: state).frame(maxWidth: 64, alignment: .trailing)
                    if let steps = state.stepLine, !state.ended { Text(steps).font(.system(size: 12)).foregroundStyle(Palette.secondary) }
                }
                CloseButton(attributes: attributes)
            }
            if state.needsYou, let ask = state.ask { AskButton(attributes: attributes, ask: ask) }
        }
        .padding(16)
    }

    private var detail: String {
        if state.phase == "done", let line = state.doneLine { return line }
        return state.longWord
    }
}

struct TurnActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: DuskTurnAttributes.self) { context in
            TurnLockScreen(attributes: context.attributes, state: context.state)
                .activityBackgroundTint(Palette.ground)
                .activitySystemActionForegroundColor(Palette.ink)
                .widgetURL(chatURL(context.attributes))
        } dynamicIsland: { context in
            let state = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    MascotView(color: context.attributes.color, size: 36).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    HStack(spacing: 10) {
                        Elapsed(state: state).frame(maxWidth: 64, alignment: .trailing)
                        CloseButton(attributes: context.attributes)
                    }
                    .padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack(spacing: 2) {
                        Text(context.attributes.botName).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                        Text(state.phase == "done" ? (state.doneLine ?? "Done") : state.longWord)
                            .font(.system(size: 13)).foregroundStyle(state.needsYou ? Palette.accentText : Palette.secondary).lineLimit(2)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if state.needsYou, let ask = state.ask {
                        AskButton(attributes: context.attributes, ask: ask).padding(.top, 4)
                    } else if let steps = state.stepLine, !state.ended {
                        Text(steps).font(.system(size: 12)).foregroundStyle(Palette.secondary)
                    }
                }
            } compactLeading: {
                MascotView(color: context.attributes.color, size: 20)
            } compactTrailing: {
                Text(state.shortWord)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(state.needsYou ? Palette.accentText : Palette.ink)
                    .lineLimit(1)
                    .frame(maxWidth: 76)
            } minimal: {
                MascotView(color: context.attributes.color, size: 18)
            }
            .widgetURL(chatURL(context.attributes))
            .keylineTint(Palette.bot(context.attributes.color))
        }
    }
}
