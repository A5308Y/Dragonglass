module WeatherTest exposing (suite)

import Atlas.Weather as Weather exposing (Hour)
import Atlas.Zone as Zone
import Expect
import Helpers exposing (day, month)
import Json.Encode as E
import Test exposing (Test, describe, test)


iso : String -> Int
iso s =
    case Zone.isoToMillis s of
        Just ms ->
            ms

        Nothing ->
            Debug.todo ("Bad timestamp in test: " ++ s)


hour : String -> Float -> Hour
hour start radiation =
    { start = iso start, radiation = radiation, cloudCover = Just 50 }


leipzig : { latitude : Float, longitude : Float }
leipzig =
    { latitude = 51.3397, longitude = 12.3731 }


suite : Test
suite =
    describe "Atlas.Weather"
        [ describe "plan"
            [ test "uses the forecast API for recent days and rounds the coordinates" <|
                \_ ->
                    Weather.plan (day "2026-10-04") leipzig { start = day "2026-09-05", end = day "2026-10-04" }
                        |> List.map .url
                        |> Expect.equal
                            [ "https://api.open-meteo.com/v1/forecast?latitude=51.34&longitude=12.37&hourly=shortwave_radiation,cloud_cover&timezone=GMT&start_date=2026-09-05&end_date=2026-10-04" ]
            , test "splits off older days to the archive" <|
                \_ ->
                    Weather.plan (day "2026-10-04") leipzig { start = day "2026-06-01", end = day "2026-10-04" }
                        |> List.map (.url >> String.split "?" >> List.head >> Maybe.withDefault "")
                        |> Expect.equal [ "https://archive-api.open-meteo.com/v1/archive", "https://api.open-meteo.com/v1/forecast" ]
            ]
        , describe "parseResponse"
            [ test "files each value under the hour it covers, which ends at the given time" <|
                \_ ->
                    E.object
                        [ ( "hourly"
                          , E.object
                                [ ( "time", E.list E.string [ "2026-10-03T12:00", "2026-10-03T13:00", "2026-10-03T14:00" ] )
                                , ( "shortwave_radiation", E.list identity [ E.float 143, E.float 151, E.null ] )
                                , ( "cloud_cover", E.list E.int [ 100, 97, 90 ] )
                                ]
                          )
                        ]
                        |> Weather.parseResponse
                        |> Expect.equal (Ok [ { start = iso "2026-10-03T11:00:00Z", radiation = 143, cloudCover = Just 100 }, { start = iso "2026-10-03T12:00:00Z", radiation = 151, cloudCover = Just 97 } ])
            , test "passes on Open-Meteo's error message" <|
                \_ ->
                    E.object [ ( "error", E.bool True ), ( "reason", E.string "out of range" ) ]
                        |> Weather.parseResponse
                        |> Expect.equal (Err "Open-Meteo: out of range")
            ]
        , describe "month files"
            [ test "merge replaces hours by start and keeps the month's own" <|
                \_ ->
                    { month = month "2026-10", hours = [ hour "2026-10-03T11:00:00Z" 100 ] }
                        |> Weather.merge [ hour "2026-10-03T11:00:00Z" 143, hour "2026-10-03T12:00:00Z" 151, hour "2026-09-30T12:00:00Z" 1 ]
                        |> .hours
                        |> List.map .radiation
                        |> Expect.equal [ 143, 151 ]
            , test "round-trips" <|
                \_ ->
                    let
                        file =
                            { month = month "2026-10", hours = [ hour "2026-10-03T11:00:00Z" 143.5, { start = iso "2026-10-03T12:00:00Z", radiation = 0, cloudCover = Nothing } ] }
                    in
                    Weather.parseFile (month "2026-10") (Weather.serializeFile file) |> Expect.equal (Ok file)
            ]
        , describe "lightDose"
            [ test "weights each hour's illuminance by the minutes spent outside in it" <|
                \_ ->
                    -- 30 min at 100 W/m² (11 klx) and 60 min at 200 W/m² (22 klx): 5.5 + 22 klx·h.
                    Weather.lightDose
                        [ hour "2026-10-03T10:00:00Z" 100, hour "2026-10-03T11:00:00Z" 200 ]
                        [ { start = iso "2026-10-03T10:30:00Z", end = iso "2026-10-03T12:00:00Z" } ]
                        |> Maybe.map (\x -> round (x * 10))
                        |> Expect.equal (Just 275)
            , test "is unknown when an outside hour has no weather" <|
                \_ ->
                    Weather.lightDose [ hour "2026-10-03T10:00:00Z" 100 ] [ { start = iso "2026-10-03T10:30:00Z", end = iso "2026-10-03T11:30:00Z" } ]
                        |> Expect.equal Nothing
            , test "is zero without time outside" <|
                \_ -> Weather.lightDose [] [] |> Expect.equal (Just 0)
            ]
        ]
