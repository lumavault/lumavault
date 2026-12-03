package main

import "testing"

func TestParseConfigDefaults(t *testing.T) {
	t.Setenv(envToken, "secret")
	cfg, err := parseConfig(nil)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.jobs != defaultJobs || cfg.apiURL != defaultAPIURL || cfg.gatewayURL != defaultGatewayURL || cfg.token != "secret" {
		t.Errorf("cfg = %+v", cfg)
	}
}

func TestParseConfigFlagBeatsEnv(t *testing.T) {
	t.Setenv(envToken, "secret")
	t.Setenv(envJobs, "2")
	cfg, err := parseConfig([]string{"-jobs", "3"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.jobs != 3 {
		t.Errorf("jobs = %d, want 3", cfg.jobs)
	}
}

func TestParseConfigRejects(t *testing.T) {
	cases := map[string]struct {
		env  map[string]string
		args []string
	}{
		"missing token":      {env: map[string]string{envToken: ""}},
		"zero jobs":          {args: []string{"-jobs", "0"}},
		"bad jobs env":       {env: map[string]string{envJobs: "many"}},
		"bad api url":        {args: []string{"-api-url", "localhost:4000"}},
		"missing local file": {args: []string{"-local-file", "/does/not/exist"}},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			t.Setenv(envToken, "secret")
			for k, v := range c.env {
				t.Setenv(k, v)
			}
			if _, err := parseConfig(c.args); err == nil {
				t.Fatal("parseConfig accepted it")
			}
		})
	}
}
