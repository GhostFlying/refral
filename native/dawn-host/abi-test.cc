// This portable check links only the Rust bridge and the C++ standard library.
namespace refral {
void CheckAbi();
}  // namespace refral

int main() { refral::CheckAbi(); }
