package generator

import (
	"fmt"
	"math"
	"math/rand"
	"time"
)

const earthRadiusKm = 6371.0

type seaCorridor struct {
	minLat, maxLat float64
	minLon, maxLon float64
	zoneType       string
}

// Safe open-water shipping corridors adjacent to the 8 zones in zones.geojson.
// Keeps baseline traffic off land and safely outside zone polygons so baseline
// vessels never fire unintended geofence breaches during benchmarks.
var maritimeCorridors = []seaCorridor{
	{minLat: 2.2, maxLat: 4.5, minLon: 95.5, maxLon: 98.4, zoneType: "coastal"},     // Malacca West Approach
	{minLat: 1.5, maxLat: 4.4, minLon: 82.0, maxLon: 95.0, zoneType: "offshore"},    // Equatorial Indian Ocean (south of Bay of Bengal)
	{minLat: 10.0, maxLat: 18.0, minLon: 61.0, maxLon: 71.0, zoneType: "offshore"},  // Arabian Sea Shipping Lane
	{minLat: 19.5, maxLat: 21.4, minLon: 60.5, maxLon: 64.5, zoneType: "coastal"},   // Gulf of Oman Approach
	{minLat: 2.0, maxLat: 8.0, minLon: 105.0, maxLon: 108.4, zoneType: "offshore"},  // South China Sea West Lane
	{minLat: -8.5, maxLat: -5.6, minLon: -2.0, maxLon: 7.5, zoneType: "offshore"},   // South Atlantic / Gulf of Guinea Approach
	{minLat: 33.8, maxLat: 34.6, minLon: 7.0, maxLon: 11.5, zoneType: "coastal"},    // Central Mediterranean Lane
	{minLat: 58.6, maxLat: 61.0, minLon: 1.0, maxLon: 4.5, zoneType: "offshore"},    // Norwegian Trench Approach
	{minLat: 67.0, maxLat: 69.4, minLon: 5.0, maxLon: 13.5, zoneType: "open_ocean"}, // Norwegian Sea Approach
	{minLat: 0.986, maxLat: 0.994, minLon: 100.2, maxLon: 103.5, zoneType: "coastal"}, // Strait of Malacca Boundary Watch (index 9)
}

// newVessel creates a vessel in a real sea lane with zone-appropriate cadence metadata.
func newVessel(index int, zoneType string) *VesselState {
	r := rand.New(rand.NewSource(int64(index+1) * 7919))

	// Special demo hero vessels positioned cleanly near Strait of Malacca / Arabian Sea
	var lat, lon, heading float64
	corridorIdx := index % 9
	c := maritimeCorridors[corridorIdx]

	switch index {
	case 0:
		// vessel-0000: patrols right along Strait of Malacca southern boundary buffer (ready for dark transit)
		lat, lon, heading = 0.990, 101.5, 90.0
		zoneType = "coastal"
		corridorIdx = 9
	case 1:
		// vessel-0001: Arabian Sea (ideal distant spoof partner for duplicate-MMSI)
		lat, lon, heading = 14.5, 66.5, 110.0
		zoneType = "offshore"
		corridorIdx = 2
	case 2:
		// vessel-0002: patrols right along Strait of Malacca southern boundary buffer (ready for loitering)
		lat, lon, heading = 0.991, 102.2, 270.0
		zoneType = "coastal"
		corridorIdx = 9
	case 3:
		// vessel-0003: outside Strait of Malacca western approach (ready for geofence crossing)
		lat, lon, heading = 3.8, 98.2, 90.0
		zoneType = "coastal"
		corridorIdx = 0
	default:
		lat = c.minLat + r.Float64()*(c.maxLat-c.minLat)
		lon = c.minLon + r.Float64()*(c.maxLon-c.minLon)
		heading = r.Float64() * 360
	}

	return &VesselState{
		ID:           fmt.Sprintf("vessel-%04d", index),
		MMSI:         fmt.Sprintf("%09d", 200000000+index),
		Lat:          lat,
		Lon:          lon,
		HeadingDeg:   heading,
		SpeedKnots:   8 + r.Float64()*10, // 8–18 knots
		ZoneType:     zoneType,
		HomeCorridor: corridorIdx,
		CadenceMs:    cadenceForZone(zoneType, r),
	}
}

// cadenceForZone returns a randomised update interval in milliseconds
// matching the zone-tier AIS cadence from PRD §3.3.
func cadenceForZone(zoneType string, r *rand.Rand) int64 {
	switch zoneType {
	case "coastal":
		return int64((2 + r.Intn(9)) * 1000)
	case "offshore":
		return int64((10 + r.Intn(21)) * 60 * 1000)
	default: // open_ocean
		return int64((30 + r.Intn(91)) * 60 * 1000)
	}
}

// advance moves the vessel along its great-circle heading by elapsed time.
func (v *VesselState) advance(elapsed time.Duration, motionScale float64) {
	if motionScale <= 0 {
		motionScale = 1.0
	}
	distanceKm := v.SpeedKnots * 1.852 * elapsed.Hours() * motionScale
	v.Lat, v.Lon = haversineProject(v.Lat, v.Lon, v.HeadingDeg, distanceKm)

	// Keep normal unscripted vessels inside their maritime corridor so they stay off land
	// and do not spam unintended geofence crossings during benchmarks.
	if v.ActiveEvent == EventNone && v.HomeCorridor >= 0 && v.HomeCorridor < len(maritimeCorridors) {
		c := maritimeCorridors[v.HomeCorridor]
		if v.Lat < c.minLat {
			v.Lat = c.minLat
			v.HeadingDeg = math.Mod(180-v.HeadingDeg+360, 360)
		} else if v.Lat > c.maxLat {
			v.Lat = c.maxLat
			v.HeadingDeg = math.Mod(180-v.HeadingDeg+360, 360)
		}
		if v.Lon < c.minLon {
			v.Lon = c.minLon
			v.HeadingDeg = math.Mod(360-v.HeadingDeg, 360)
		} else if v.Lon > c.maxLon {
			v.Lon = c.maxLon
			v.HeadingDeg = math.Mod(360-v.HeadingDeg, 360)
		}
		return
	}

	if v.Lat > 85 {
		v.Lat = 85
		v.HeadingDeg = math.Mod(v.HeadingDeg+180, 360)
	}
	if v.Lat < -85 {
		v.Lat = -85
		v.HeadingDeg = math.Mod(v.HeadingDeg+180, 360)
	}
	for v.Lon > 180 {
		v.Lon -= 360
	}
	for v.Lon < -180 {
		v.Lon += 360
	}
}

// haversineProject returns the lat/lon reached by travelling distanceKm
// from (lat, lon) along the given bearing (degrees true).
func haversineProject(lat, lon, bearingDeg, distanceKm float64) (float64, float64) {
	δ := distanceKm / earthRadiusKm
	θ := deg2rad(bearingDeg)
	φ1 := deg2rad(lat)
	λ1 := deg2rad(lon)

	φ2 := math.Asin(math.Sin(φ1)*math.Cos(δ) +
		math.Cos(φ1)*math.Sin(δ)*math.Cos(θ))
	λ2 := λ1 + math.Atan2(
		math.Sin(θ)*math.Sin(δ)*math.Cos(φ1),
		math.Cos(δ)-math.Sin(φ1)*math.Sin(φ2),
	)
	return rad2deg(φ2), rad2deg(λ2)
}

// HaversineDistanceKm returns the great-circle distance in km between two points.
func HaversineDistanceKm(lat1, lon1, lat2, lon2 float64) float64 {
	φ1, φ2 := deg2rad(lat1), deg2rad(lat2)
	Δφ := deg2rad(lat2 - lat1)
	Δλ := deg2rad(lon2 - lon1)
	a := math.Sin(Δφ/2)*math.Sin(Δφ/2) +
		math.Cos(φ1)*math.Cos(φ2)*math.Sin(Δλ/2)*math.Sin(Δλ/2)
	return earthRadiusKm * 2 * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
}

func deg2rad(d float64) float64 { return d * math.Pi / 180 }
func rad2deg(r float64) float64 { return r * 180 / math.Pi }
