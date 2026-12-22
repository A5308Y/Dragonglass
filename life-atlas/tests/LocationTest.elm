module LocationTest exposing (suite)

import Atlas.Location as Location exposing (Kind(..), Place(..))
import Atlas.Sun as Sun
import Atlas.Tags as Tags
import Atlas.Zone as Zone exposing (Zone)
import Expect
import Helpers exposing (day)
import Test exposing (Test, describe, test)


berlin : Zone
berlin =
    Zone.fromEras
        [ { start = iso "2026-03-29T01:00:00Z", offset = 120 }
        , { start = iso "2026-10-25T01:00:00Z", offset = 60 }
        ]


home : Sun.Coordinates
home =
    { latitude = 52.52, longitude = 13.405 }


iso : String -> Int
iso s =
    case Zone.isoToMillis s of
        Just ms ->
            ms

        Nothing ->
            Debug.todo ("Bad timestamp in test: " ++ s)


clock : Int -> String
clock ms =
    let
        local =
            Zone.toLocal berlin ms
    in
    Tags.clockToString (Tags.clockFromMinutes local.minutes)


{-| Sunrise and sunset in Berlin, local minutes after midnight.
-}
sunMinutes : String -> Maybe ( Int, Int )
sunMinutes d =
    case Sun.daylight home (day d) of
        Sun.SunUp { rise, set } ->
            Just ( (Zone.toLocal berlin rise).minutes, (Zone.toLocal berlin set).minutes )

        _ ->
            Nothing


log : String
log =
    String.join "\n"
        [ "2026-10-02T08:00:00+02:00 leave home"
        , "2026-10-02T09:30:00+02:00 arrive home"
        , "not an event"
        , ""
        , "2026-10-02T17:00:00+02:00 leave home"
        , "2026-10-02T19:00:00+02:00 arrive home"
        , "2026-10-03T12:00:00+02:00 leave home"
        , "2026-10-03T13:00:00+02:00 leave home"
        , "2026-10-03T15:00:00+02:00 arrive home"
        ]


settings : Location.Settings
settings =
    { home = Just home, zone = berlin, now = iso "2026-10-04T12:00:00+02:00" }


suite : Test
suite =
    describe "Location"
        [ describe "Sun"
            [ test "is within two minutes of NOAA's full algorithm in Berlin" <|
                \_ ->
                    -- Reference times from the NOAA solar calculator spreadsheet formulas.
                    [ ( "2026-06-21", ( 4 * 60 + 43, 21 * 60 + 33 ) )
                    , ( "2026-12-21", ( 8 * 60 + 15, 15 * 60 + 54 ) )
                    , ( "2026-10-02", ( 7 * 60 + 9, 18 * 60 + 42 ) )
                    ]
                        |> List.map
                            (\( d, ( rise, set ) ) ->
                                case sunMinutes d of
                                    Just ( r, st ) ->
                                        abs (r - rise) <= 2 && abs (st - set) <= 2

                                    Nothing ->
                                        False
                            )
                        |> Expect.equal [ True, True, True ]
            , test "knows polar day and night" <|
                \_ ->
                    [ Sun.daylight { latitude = 78.2, longitude = 15.6 } (day "2026-06-21"), Sun.daylight { latitude = 78.2, longitude = 15.6 } (day "2026-12-21") ]
                        |> Expect.equal [ Sun.PolarDay, Sun.PolarNight ]
            ]
        , describe "parseLog"
            [ test "accepts the variants Shortcuts can produce" <|
                \_ ->
                    [ "2026-10-02T08:00:00+02:00 leave home"
                    , "2026-10-02 08:00 +0200 left home"
                    , "2026-10-02T06:00Z leave"
                    , "\u{FEFF}2026-10-02T08:00:00.000+02:00 Leave Home"
                    , "2026-10-02 08:00:00 leave home"
                    , "leave home 2026-10-02T08:00:00+02:00"
                    ]
                        |> List.map (Location.parse berlin >> List.map .time)
                        |> Expect.equal (List.repeat 6 [ iso "2026-10-02T06:00:00Z" ])
            , test "reads the log as the shortcut writes it" <|
                \_ ->
                    Location.parse berlin "arrive home 2026-10-04T15:05:17+02:00\nleave home 2026-10-04T15:05:24+02:00\narrive home 2026-10-04T15:05:30+02:00\n\nleave home 2026-10-04T17:29:42+02:00\narrive home 2026-10-04T20:21:02+02:00\n"
                        |> List.map .kind
                        |> Expect.equal [ Arrive, Leave, Arrive, Leave, Arrive ]
            , test "reports lines it can't read, ignoring blank ones" <|
                \_ ->
                    Location.parseLog berlin "4 Oct 2026 at 08:12 leave home\n\n2026-10-02T08:00:00+02:00 leave work\n2026-10-02T08:00:00+02:00 arrive home"
                        |> (\p -> ( List.length p.events, p.skipped ))
                        |> Expect.equal ( 1, [ "4 Oct 2026 at 08:12 leave home", "2026-10-02T08:00:00+02:00 leave work" ] )
            ]
        , test "parse skips lines that aren't events" <|
            \_ -> Location.parse berlin log |> List.map .kind |> Expect.equal [ Leave, Arrive, Leave, Arrive, Leave, Leave, Arrive ]
        , describe "spans"
            [ test "home after arriving, outside after leaving, unknown before the first event" <|
                \_ ->
                    Location.spans settings.now { start = iso "2026-10-02T07:00:00+02:00", end = iso "2026-10-02T20:00:00+02:00" } (Location.parse berlin log)
                        |> List.map (\s -> ( clock s.start, clock s.end, s.place ))
                        |> Expect.equal
                            [ ( "07:00", "08:00", Unknown )
                            , ( "08:00", "09:30", Outside )
                            , ( "09:30", "17:00", Home )
                            , ( "17:00", "19:00", Outside )
                            , ( "19:00", "20:00", Home )
                            ]
            , test "a missed arrival makes the stretch unknown" <|
                \_ ->
                    Location.spans settings.now { start = iso "2026-10-03T11:00:00+02:00", end = iso "2026-10-03T16:00:00+02:00" } (Location.parse berlin log)
                        |> List.map (\s -> ( clock s.start, clock s.end, s.place ))
                        |> Expect.equal [ ( "11:00", "12:00", Home ), ( "12:00", "13:00", Unknown ), ( "13:00", "15:00", Outside ), ( "15:00", "16:00", Home ) ]
            , test "stops at now" <|
                \_ ->
                    Location.spans (iso "2026-10-02T18:00:00+02:00") { start = iso "2026-10-02T17:30:00+02:00", end = iso "2026-10-02T20:00:00+02:00" } (Location.parse berlin log)
                        |> List.map (\s -> ( clock s.start, clock s.end, s.place ))
                        |> Expect.equal [ ( "17:30", "18:00", Outside ) ]
            ]
        , describe "exposure"
            [ test "is unknown for a day with a gap" <|
                \_ ->
                    ( Location.exposure settings (Location.parse berlin log) [] (day "2026-10-02"), Location.exposure settings (Location.parse berlin log) [] (day "2026-10-03") )
                        |> Expect.equal ( Nothing, Nothing )
            , test "counts outside and daylight outside minutes for a fully known day" <|
                \_ ->
                    let
                        events =
                            Location.parse berlin ("2026-10-01T22:00:00+02:00 arrive home\n" ++ log)
                    in
                    Location.exposure settings events [] (day "2026-10-02")
                        -- 08:00–09:30 and 17:00–19:00 outside; daylight about 07:09–18:42.
                        |> Maybe.map (\e -> ( e.outside, e.daylightOutside |> Maybe.map (\m -> abs (m - 192) <= 2), e.firstDaylightOutside ))
                        |> Expect.equal (Just ( 210, Just True, Just (8 * 60) ))
            , test "has no daylight values without home coordinates" <|
                \_ ->
                    Location.exposure { settings | home = Nothing } (Location.parse berlin ("2026-10-01T22:00:00+02:00 arrive home\n" ++ log)) [] (day "2026-10-02")
                        |> Maybe.map .daylightOutside
                        |> Expect.equal (Just Nothing)
            , test "a day without leaving is zero, not unknown" <|
                \_ ->
                    Location.exposure settings (Location.parse berlin "2026-09-30T22:00:00+02:00 arrive home") [] (day "2026-10-01")
                        |> Expect.equal (Just { outside = 0, daylightOutside = Just 0, firstDaylightOutside = Nothing, outdoorLight = Nothing })
            ]
        ]
