package handlers

import "testing"

func TestParseLLMProposalTolerant(t *testing.T) {
	obj := `{"explanation":"x","action":"none","target":{"kind":"Deployment","namespace":"n","name":"d"}}`
	for name, reply := range map[string]string{
		"plain":  obj,
		"fenced": "```json\n" + obj + "\n```",
		"prose":  "Here is my answer {see below}:\n" + obj + "\nHope that helps {ok}.",
	} {
		p, err := parseLLMProposal(reply)
		if err != nil || p.Action != "none" || p.Target.Name != "d" {
			t.Errorf("%s: got %+v, %v", name, p, err)
		}
	}
	for name, reply := range map[string]string{
		"empty":     "  ",
		"truncated": `{"explanation":"x","action":"patch","patch":{"spec":`,
		"noaction":  `{"explanation":"x"}`,
		"none":      "no json here",
	} {
		if p, err := parseLLMProposal(reply); err == nil {
			t.Errorf("%s: want error, got %+v", name, p)
		}
	}
}
