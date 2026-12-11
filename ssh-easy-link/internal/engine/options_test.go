package engine

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestMutationMutexIsolatesSandboxesOnly(t *testing.T) {
	t.Setenv("SSH_EASY_LINK_HOME", "")
	t.Setenv("SSH_EASY_LINK_DATA", "")
	if got := CurrentPaths().MutationMutex(); got != mutationMutex {
		t.Fatalf("production mutex = %q, want %q", got, mutationMutex)
	}

	dirA, dirB := t.TempDir(), t.TempDir()
	t.Setenv("SSH_EASY_LINK_HOME", filepath.Join(dirA, "home"))
	t.Setenv("SSH_EASY_LINK_DATA", filepath.Join(dirA, "data"))
	mutexA1 := CurrentPaths().MutationMutex()
	mutexA2 := CurrentPaths().MutationMutex()
	if mutexA1 == mutationMutex || !strings.HasPrefix(mutexA1, `Local\WindowsSshWizardMutation-`) {
		t.Fatalf("sandbox mutex = %q, want Local\\WindowsSshWizardMutation-*", mutexA1)
	}
	if mutexA1 != mutexA2 {
		t.Fatalf("same sandbox produced different mutexes: %q vs %q", mutexA1, mutexA2)
	}

	t.Setenv("SSH_EASY_LINK_HOME", filepath.Join(dirB, "home"))
	t.Setenv("SSH_EASY_LINK_DATA", filepath.Join(dirB, "data"))
	if mutexB := CurrentPaths().MutationMutex(); mutexB == mutexA1 {
		t.Fatalf("distinct sandboxes collided on mutex %q", mutexB)
	}
}
