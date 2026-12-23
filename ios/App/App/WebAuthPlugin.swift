import Foundation
import UIKit
import AuthenticationServices
import Capacitor

// In-app sign-in for third-party accounts (Gmail first), exposed to the web app
// as the "WebAuth" plugin (native-bridge.js → nativeWebAuth()).
//
// Google blocks its OAuth pages inside an embedded web view (the app's own
// WKWebView), so the sign-in runs in Apple's ASWebAuthenticationSession — the
// system sign-in sheet other apps use for "Sign in with Google". It shares
// Safari's cookies, so an existing Google sign-in is reused.
//   • start({ url, callbackScheme }) — opens `url` in the sheet; resolves
//     { url } with the callback URL when the flow redirects to
//     `callbackScheme://…` (the sheet then closes by itself), or
//     { cancelled: true } if the user closes it.
//   • appleSignIn({ nonce }) — Sign in with Apple, the iPhone's own sheet (Face ID),
//     for signing in to Liv itself (owner, 2026-12-12: native, iPhone only). `nonce`
//     is the SHA-256 (hex) of a random value the page keeps; Apple puts it in the
//     identity token and Supabase checks it (signInWithIdToken). Resolves
//     { idToken, givenName, familyName, email } or { cancelled: true }. Nothing is
//     stored here; the page hands the token to Supabase straight away.
@objc(WebAuthPlugin)
public class WebAuthPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    public let identifier = "WebAuthPlugin"
    public let jsName = "WebAuth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appleSignIn", returnType: CAPPluginReturnPromise)
    ]

    private var session: ASWebAuthenticationSession?
    private var appleCall: CAPPluginCall?
    private var appleController: ASAuthorizationController?

    @objc func appleSignIn(_ call: CAPPluginCall) {
        guard let nonce = call.getString("nonce"), nonce.count == 64,
              nonce.allSatisfy({ $0.isHexDigit }) else {
            call.reject("A SHA-256 nonce is required.")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.appleCall != nil {
                call.reject("Sign in with Apple is already open.")
                return
            }
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            request.nonce = nonce
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.appleCall = call
            self.appleController = controller
            controller.performRequests()
        }
    }

    private func finishApple() {
        appleCall = nil
        appleController = nil
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let call = appleCall else { return }
        defer { finishApple() }
        guard let cred = authorization.credential as? ASAuthorizationAppleIDCredential,
              let tokenData = cred.identityToken,
              let token = String(data: tokenData, encoding: .utf8) else {
            call.reject("Apple didn't return a sign-in token.")
            return
        }
        // Apple sends the name and email only the first time someone signs in.
        call.resolve([
            "idToken": token,
            "givenName": cred.fullName?.givenName ?? "",
            "familyName": cred.fullName?.familyName ?? "",
            "email": cred.email ?? ""
        ])
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        guard let call = appleCall else { return }
        defer { finishApple() }
        if let err = error as? ASAuthorizationError, err.code == .canceled {
            call.resolve(["cancelled": true])
        } else {
            call.reject(error.localizedDescription)
        }
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        return bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw), url.scheme == "https" else {
            call.reject("A valid https url is required.")
            return
        }
        guard let scheme = call.getString("callbackScheme"), !scheme.isEmpty else {
            call.reject("A callbackScheme is required.")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.session != nil {
                call.reject("A sign-in is already open.")
                return
            }
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { [weak self] callbackURL, error in
                self?.session = nil
                if let callbackURL = callbackURL {
                    call.resolve(["url": callbackURL.absoluteString])
                } else if let err = error as? ASWebAuthenticationSessionError, err.code == .canceledLogin {
                    call.resolve(["cancelled": true])
                } else {
                    call.reject(error?.localizedDescription ?? "Sign-in failed.")
                }
            }
            session.presentationContextProvider = self
            // Reuse Safari's cookies so an existing Google sign-in carries over.
            session.prefersEphemeralWebBrowserSession = false
            self.session = session
            if !session.start() {
                self.session = nil
                call.reject("Couldn't open the sign-in sheet.")
            }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        return bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}
