package generator

// DefaultConfig returns a config suitable for the live demo and benchmark.
// VesselCount=200 with TargetRate=60000 comfortably sustains ≥50k msg/sec.
func DefaultConfig() Config {
	return Config{
		VesselCount:  200,
		OutputBuffer: 50000,
		TriggerPort:  8081,
		DataDir:      "data",
		TargetRate:   60000,
		MotionScale:  25.0,
	}
}
