package handlers

import "testing"

func TestExecCommandDefault(t *testing.T) {
	if got := execCommand(""); len(got) != 1 || got[0] != "/bin/sh" {
		t.Errorf("execCommand(\"\") = %v, want [/bin/sh]", got)
	}
	if got := execCommand("ls -la"); len(got) != 2 || got[0] != "ls" || got[1] != "-la" {
		t.Errorf("execCommand(\"ls -la\") = %v, want [ls -la]", got)
	}
}
