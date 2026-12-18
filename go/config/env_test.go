package config

import "testing"

func TestReadOnlyEnvAcceptsCommonTruthyValues(t *testing.T) {
	for v, want := range map[string]bool{"true": true, "TRUE": true, "True": true, "1": true, "": false, "false": false, "0": false} {
		t.Setenv("READ_ONLY", v)
		cfg, err := Load()
		if err != nil {
			t.Fatal(err)
		}
		if cfg.ReadOnly != want {
			t.Errorf("READ_ONLY=%q: ReadOnly=%v, want %v", v, cfg.ReadOnly, want)
		}
	}
}
