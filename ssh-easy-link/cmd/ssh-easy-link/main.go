// Command ssh-easy-link is the single-file program. Without arguments it prints usage.
package main

import (
	"fmt"
	"os"

	"ssh-easy-link/internal/engine"
)

func main() {
	attachConsole()
	args := os.Args[1:]
	code := 0
	switch {
	case len(args) == 0 || (len(args) == 1 && (args[0] == "--help" || args[0] == "help" || args[0] == "-h")):
		fmt.Println(engine.Help)
	case len(args) == 1 && args[0] == "--version":
		fmt.Println(engine.Product + " " + engine.Version)
	default:
		code = engine.RunCommand(args, os.Stdout)
	}
	os.Exit(code)
}
