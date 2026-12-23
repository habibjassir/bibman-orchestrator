class ProofstackGate < Formula
  desc "Zero-dependency deterministic verification gate engine for Proofstack Protocol v1"
  homepage "https://github.com/habibjassir/bibman-orchestrator"
  url "https://github.com/habibjassir/bibman-orchestrator/archive/refs/tags/v0.3.1.tar.gz"
  sha256 "58832df21562d580e8911fefc3bab561d2e0e8bfb699ac615aab9d30f02bd317"
  license "MIT"

  depends_on "rust" => :build

  def install
    system "cargo", "install", *std_cargo_args(path: "engines/rust")
  end

  test do
    output = shell_output("#{bin}/proofstack-gate profiles --json")
    assert_match '"schemaVersion": "1.0"', output
  end
end
