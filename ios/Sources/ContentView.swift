import SwiftUI

struct ContentView: View {
    @AppStorage("idroid_server_url") private var savedServerURL: String = ""
    @State private var draftURL: String = ""
    @State private var showSettings: Bool = false
    @State private var reloadTrigger: Int = 0
    @State private var urlError: String? = nil

    private var activeURL: URL? {
        let trimmed = savedServerURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return URL(string: trimmed)
    }

    var body: some View {
        ZStack {
            Color(red: 0.035, green: 0.047, blue: 0.078)
                .ignoresSafeArea()

            if let url = activeURL {
                ZStack(alignment: .topTrailing) {
                    AndroidWebView(url: url, reloadTrigger: reloadTrigger)
                        .ignoresSafeArea(edges: .bottom)

                    Button {
                        draftURL = savedServerURL
                        urlError = nil
                        showSettings = true
                    } label: {
                        Image(systemName: "gearshape.fill")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundColor(.white.opacity(0.9))
                            .frame(width: 34, height: 34)
                            .background(Color.black.opacity(0.45))
                            .clipShape(Circle())
                            .overlay(
                                Circle().stroke(Color.white.opacity(0.15), lineWidth: 1)
                            )
                    }
                    .padding(.top, 10)
                    .padding(.trailing, 96)
                }
            } else {
                setupView
            }
        }
        .sheet(isPresented: $showSettings) {
            settingsSheet
        }
        .onAppear {
            if draftURL.isEmpty {
                draftURL = savedServerURL.isEmpty ? "http://192.168.68.51:3000" : savedServerURL
            }
        }
    }

    private var setupView: some View {
        VStack(spacing: 20) {
            Spacer()

            ZStack {
                RoundedRectangle(cornerRadius: 22)
                    .fill(
                        LinearGradient(
                            colors: [Color.blue, Color.cyan],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .frame(width: 82, height: 82)
                Text("iD")
                    .font(.system(size: 34, weight: .heavy, design: .rounded))
                    .foregroundColor(.white)
            }

            VStack(spacing: 8) {
                Text("iDroidStack")
                    .font(.system(size: 28, weight: .bold))
                    .foregroundColor(.white)
                Text("Connect to your PC or 24/7 Cloud Android engine to install and run APK apps right inside this app.")
                    .font(.subheadline)
                    .foregroundColor(.gray)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
            }

            VStack(alignment: .leading, spacing: 8) {
                Text("Android Server URL")
                    .font(.caption)
                    .fontWeight(.semibold)
                    .foregroundColor(.gray)

                TextField("http://192.168.x.x:3000 or https://...", text: $draftURL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled(true)
                    .padding(14)
                    .background(Color.white.opacity(0.07))
                    .cornerRadius(12)
                    .overlay(
                        RoundedRectangle(cornerRadius: 12)
                            .stroke(Color.white.opacity(0.12), lineWidth: 1)
                    )
                    .foregroundColor(.white)

                if let err = urlError {
                    Text(err)
                        .font(.caption)
                        .foregroundColor(.red)
                }
            }
            .padding(.horizontal, 24)

            Button {
                saveAndConnect()
            } label: {
                Text("Launch Android Engine")
                    .font(.headline)
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 15)
                    .background(
                        LinearGradient(
                            colors: [Color.blue, Color.cyan],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                    .cornerRadius(14)
            }
            .padding(.horizontal, 24)

            Spacer()
        }
    }

    private var settingsSheet: some View {
        NavigationView {
            Form {
                Section(header: Text("Server Connection")) {
                    TextField("https://your-server-url", text: $draftURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)

                    if let err = urlError {
                        Text(err).foregroundColor(.red).font(.caption)
                    }
                }

                Section {
                    Button("Save & Reconnect") {
                        if saveAndConnect() {
                            showSettings = false
                        }
                    }

                    Button("Reload Current Session") {
                        reloadTrigger += 1
                        showSettings = false
                    }

                    Button("Disconnect Server", role: .destructive) {
                        savedServerURL = ""
                        showSettings = false
                    }
                }
            }
            .navigationTitle("iDroidStack Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { showSettings = false }
                }
            }
        }
        .preferredColorScheme(.dark)
    }

    @discardableResult
    private func saveAndConnect() -> Bool {
        var cleaned = draftURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if !cleaned.isEmpty && !cleaned.hasPrefix("http://") && !cleaned.hasPrefix("https://") {
            cleaned = "http://" + cleaned
        }
        guard let parsed = URL(string: cleaned), parsed.host != nil else {
            urlError = "Please enter a valid URL (e.g. http://192.168.68.51:3000)"
            return false
        }
        urlError = nil
        savedServerURL = cleaned
        reloadTrigger += 1
        return true
    }
}
