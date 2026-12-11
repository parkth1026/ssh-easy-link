package engine

import (
	"strings"
	"testing"
)

// A caller with a trimmed environment (no USERNAME) must still get the bare account name, as JS os.userInfo() gave.
func TestUserNameWithoutEnvironment(t *testing.T) {
	t.Setenv("USERNAME", "")
	name := userName()
	if name == "" || strings.Contains(name, `\`) {
		t.Fatalf("userName() = %q, want the bare account name of this process", name)
	}
}
