//go:build !e2etest

package web

const e2eTestBuild = false

func defaultAdapter() Adapter {
	return engineAdapter{}
}
