import UIKit

// "Ask Liv about this page" (BROWSER_DESIGN.md §12, step 5; the owner 2026-12-09: a panel
// over the page, the page staying open behind it). A small native chat: the person's
// question (and, with the first one, the page's text as Liv's reader script read it)
// goes to Liv's own chat in the app, and her reply comes back here. Liv only reads the
// page when asked; never in private browsing; never bank, bill or tax pages (the app
// refuses those). The page text is untrusted — the app fences it as information.
final class LivAskViewController: UIViewController, UITextFieldDelegate {
    // (question, include the page's text?) — the plugin passes it on to Liv's JS.
    var onSend: ((String, Bool) -> Void)?

    private let pageTitle: String
    private var sentPage = false
    private var waiting = false
    private let transcript = UITextView()
    private let input = UITextField()
    private let sendButton = UIButton(type: .system)
    private let status = UILabel()
    private var log = NSMutableAttributedString()

    init(pageTitle: String) {
        self.pageTitle = pageTitle
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        title = "Ask Liv"
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(done))

        transcript.isEditable = false
        transcript.font = .preferredFont(forTextStyle: .body)
        transcript.textContainerInset = UIEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
        transcript.backgroundColor = .clear
        status.font = .preferredFont(forTextStyle: .footnote)
        status.textColor = .secondaryLabel
        status.numberOfLines = 2
        status.text = "About: \(pageTitle)"

        input.placeholder = "Ask about this page"
        input.borderStyle = .roundedRect
        input.returnKeyType = .send
        input.delegate = self
        input.clearButtonMode = .whileEditing
        sendButton.setImage(UIImage(systemName: "arrow.up.circle.fill"), for: .normal)
        sendButton.addTarget(self, action: #selector(sendTapped), for: .touchUpInside)

        let row = UIStackView(arrangedSubviews: [input, sendButton])
        row.spacing = 8
        let stack = UIStackView(arrangedSubviews: [status, transcript, row])
        stack.axis = .vertical
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let g = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: g.topAnchor, constant: 8),
            stack.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 12),
            stack.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -12),
            stack.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -8),
            sendButton.widthAnchor.constraint(equalToConstant: 36)
        ])
        input.becomeFirstResponder()
    }

    @objc private func done() { dismiss(animated: true) }
    @objc private func sendTapped() { send() }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool { send(); return false }

    private func append(_ who: String, _ text: String, color: UIColor) {
        let head = NSAttributedString(string: "\(who)\n", attributes: [.font: UIFont.preferredFont(forTextStyle: .headline), .foregroundColor: color])
        let body = NSAttributedString(string: "\(text)\n\n", attributes: [.font: UIFont.preferredFont(forTextStyle: .body), .foregroundColor: UIColor.label])
        log.append(head)
        log.append(body)
        transcript.attributedText = log
        transcript.scrollRangeToVisible(NSRange(location: max(0, log.length - 1), length: 1))
    }

    private func send() {
        let q = (input.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !waiting else { return }
        input.text = ""
        append("You", q, color: view.tintColor)
        waiting = true
        status.text = sentPage ? "Liv is thinking…" : "Liv is reading the page…"
        onSend?(q, !sentPage)
        sentPage = true
    }

    // The reply from Liv's chat (or why there isn't one).
    func receive(text: String, error: String?) {
        waiting = false
        status.text = "About: \(pageTitle)"
        if let error = error, !error.isEmpty { append("Liv", error, color: .systemOrange); return }
        append("Liv", text.isEmpty ? "(no answer)" : text, color: .systemPurple)
    }
}
