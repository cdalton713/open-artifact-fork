// Signs with a key of this Mac's Secure Enclave, for scripts/sign-templates.mjs. The key never leaves the chip: the file
// it is kept in is a reference that only this Mac's chip can open, and each use asks for the person (Touch ID, or the
// Mac's password).
//
//   swift secure-enclave.swift available
//   swift secure-enclave.swift create <file> [none]   -> the public key (SubjectPublicKeyInfo, DER, base64)
//   swift secure-enclave.swift public <file>
//   swift secure-enclave.swift sign <file> <why>       <- the text on stdin; -> its signature (DER, base64)
//
// `none` makes a key that asks for nobody: for trying this out only.
import CryptoKit
import Foundation
import LocalAuthentication

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data("secure-enclave: \(message)\n".utf8))
  exit(1)
}

func load(_ path: String, _ context: LAContext? = nil) throws -> SecureEnclave.P256.Signing.PrivateKey {
  let kept = try Data(contentsOf: URL(fileURLWithPath: path))
  return try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: kept, authenticationContext: context)
}

let args = Array(CommandLine.arguments.dropFirst())
guard let command = args.first else { fail("available | create <file> | public <file> | sign <file> <why>") }
guard SecureEnclave.isAvailable else { fail("this Mac has no Secure Enclave this program can use") }
if command == "available" {
  print("yes")
  exit(0)
}
guard args.count > 1 else { fail("\(command) needs a file") }
let path = args[1]

do {
  switch command {
  case "create":
    if FileManager.default.fileExists(atPath: path) { fail("\(path) exists already") }
    var flags: SecAccessControlCreateFlags = [.privateKeyUsage]
    if !(args.count > 2 && args[2] == "none") { flags.insert(.userPresence) }
    var error: Unmanaged<CFError>?
    guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, flags, &error) else {
      fail("no access control: \(String(describing: error?.takeRetainedValue()))")
    }
    let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
    guard FileManager.default.createFile(atPath: path, contents: key.dataRepresentation, attributes: [.posixPermissions: 0o600]) else { fail("cannot write \(path)") }
    print(key.publicKey.derRepresentation.base64EncodedString())
  case "public":
    print(try load(path).publicKey.derRepresentation.base64EncodedString())
  case "sign":
    let context = LAContext()
    context.localizedReason = args.count > 2 ? args[2] : "sign the official template list"
    let text = FileHandle.standardInput.readDataToEndOfFile()
    guard !text.isEmpty else { fail("nothing to sign on stdin") }
    print(try load(path, context).signature(for: text).derRepresentation.base64EncodedString())
  default:
    fail("no command \(command)")
  }
} catch {
  fail(error.localizedDescription)
}
