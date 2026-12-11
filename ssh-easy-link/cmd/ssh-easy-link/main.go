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
	switch {
	case len(args) == 0:
		os.Exit(web.Run(os.Stdout))
	case len(args) == 1 && (args[0] == "--help" || args[0] == "help" || args[0] == "-h"):
		fmt.Println(engine.Help)
		os.Exit(0)
	case len(args) == 1 && args[0] == "--version":
		fmt.Println(engine.Product + " " + engine.Version)
		os.Exit(0)
	default:
		os.Exit(engine.RunCommand(args, os.Stdout))
	}
}
