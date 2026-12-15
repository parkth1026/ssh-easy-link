package main

import (
	"fmt"
	"os"

	"ssh-easy-link/internal/engine"
	"ssh-easy-link/internal/web"
)

func main() {
	args := os.Args[1:]
	if askpassURL := os.Getenv(engine.AskpassURLEnv); askpassURL != "" {
		os.Exit(engine.RunAskpassHelper(askpassURL, os.Getenv(engine.AskpassTokenEnv), args, os.Stdout))
	}
	if len(args) == 1 && args[0] == engine.InternalClipboardFinal {
		os.Exit(engine.RunClipboardWorker(os.Stdin))
	}
	attachConsole()
	if len(args) == 0 {
		os.Exit(web.Run(os.Stdout))
	}
	lang, cleanArgs, langErr := engine.ResolveCLILang(args)
	switch {
	case langErr == nil && len(cleanArgs) == 1 && (cleanArgs[0] == "--help" || cleanArgs[0] == "help" || cleanArgs[0] == "-h"):
		fmt.Println(engine.HelpFor(lang))
		os.Exit(0)
	case langErr == nil && len(cleanArgs) == 1 && cleanArgs[0] == "--version":
		fmt.Println(engine.Product + " " + engine.Version)
		os.Exit(0)
	default:
		os.Exit(engine.RunCommand(args, os.Stdout))
	}
}
