module Atlas.Sun exposing (Coordinates, Daylight(..), coordinatesDecoder, daylight)

{-| Sunrise and sunset, from the sunrise equation (NOAA's simplified solar
position). Accurate to a minute or two, which is plenty for "was it light
outside".
-}

import Json.Decode as D
import Atlas.Day as Day exposing (Day)


type alias Coordinates =
    { latitude : Float, longitude : Float }


type Daylight
    = -- Sunrise and sunset, epoch ms.
      SunUp { rise : Int, set : Int }
    | PolarDay
    | PolarNight


coordinatesDecoder : D.Decoder Coordinates
coordinatesDecoder =
    D.map2 Coordinates (D.field "latitude" D.float) (D.field "longitude" D.float)


{-| Daylight on a calendar day at a place.
-}
daylight : Coordinates -> Day -> Daylight
daylight { latitude, longitude } day =
    let
        rad =
            degrees

        -- Days since 2000-01-01 12:00 UTC, at the place's solar noon.
        n =
            toFloat (Day.toInt day - 10957)

        meanNoon =
            n - longitude / 360

        anomaly =
            modFloat (357.5291 + 0.98560028 * meanNoon) 360

        center =
            1.9148 * sin (rad anomaly) + 0.02 * sin (rad (2 * anomaly)) + 0.0003 * sin (rad (3 * anomaly))

        eclipticLongitude =
            modFloat (anomaly + center + 180 + 102.9372) 360

        transit =
            2451545.0 + meanNoon + 0.0053 * sin (rad anomaly) - 0.0069 * sin (rad (2 * eclipticLongitude))

        declination =
            asin (sin (rad eclipticLongitude) * sin (rad 23.4397))

        -- -0.833°: refraction and the sun's radius, as for published sunrise times.
        cosHourAngle =
            (sin (rad -0.833) - sin (rad latitude) * sin declination) / (cos (rad latitude) * cos declination)

        toMillis julian =
            round ((julian - 2440587.5) * 86400000)
    in
    if cosHourAngle < -1 then
        PolarDay

    else if cosHourAngle > 1 then
        PolarNight

    else
        let
            halfDay =
                acos cosHourAngle * 180 / pi / 360
        in
        SunUp { rise = toMillis (transit - halfDay), set = toMillis (transit + halfDay) }


modFloat : Float -> Float -> Float
modFloat x m =
    x - m * toFloat (floor (x / m))
