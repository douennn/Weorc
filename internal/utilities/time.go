package utilities

import "time"

// TimeFormat is the canonical schema timestamp format (ISO-8601 UTC, milliseconds), owned
// here so test fakes build on it: a format drift breaks one const, not two copies.
const TimeFormat = "2006-01-02T15:04:05.000Z"

func NowISO() string { return time.Now().UTC().Format(TimeFormat) }
