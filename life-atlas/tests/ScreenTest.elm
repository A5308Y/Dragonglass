module ScreenTest exposing (suite)

import Dict
import Expect
import Helpers exposing (day)
import Atlas.Screen as Screen exposing (Kind(..))
import Atlas.Zone as Zone exposing (Zone)
import Test exposing (Test, describe, test)


berlin : Zone
berlin =
    Zone.fromEras [ { start = 0, offset = 120 } ]


iso : String -> Int
iso s =
    case Zone.isoToMillis s of
        Just ms ->
            ms

        Nothing ->
            Debug.todo ("Bad timestamp in test: " ++ s)


pmset : String
pmset =
    String.join "\n"
        [ "PM ASL data store: /var/log/powermanagement"
        , "2026-10-04 20:00:00 +0200 Assertions          \tPID 1(x) Created ..."
        , "2026-10-04 21:30:00 +0200 Notification        \tDisplay is turned on   \t"
        , "2026-10-04 22:00:00 +0200 DarkWake            \tDarkWake from Deep Idle"
        , "2026-10-04 23:10:00 +0200 Notification        \tDisplay is turned off  \t"
        , "2026-10-05 07:00:00 +0200 Notification        \tDisplay is turned on   \t"
        ]


input : Screen.Input
input =
    { log =
        { events = Screen.parsePmset berlin pmset
        , covered = [ { start = iso "2026-10-04T00:00:00+02:00", end = iso "2026-10-05T08:00:00+02:00" } ]
        }
    , zone = berlin
    , now = iso "2026-10-05T08:00:00+02:00"
    }


suite : Test
suite =
    describe "Atlas.Screen"
        [ test "picks the display events out of pmset's log" <|
            \_ ->
                Screen.parsePmset berlin pmset
                    |> Expect.equal
                        [ { time = iso "2026-10-04T21:30:00+02:00", kind = On }
                        , { time = iso "2026-10-04T23:10:00+02:00", kind = Off }
                        , { time = iso "2026-10-05T07:00:00+02:00", kind = On }
                        ]
        , test "the vault log round-trips, merging without duplicates" <|
            \_ ->
                let
                    log =
                        input.log

                    again =
                        Screen.merge log (Screen.parseLog (Screen.serialize log))
                in
                ( Screen.parseLog (Screen.serialize log), again ) |> Expect.equal ( log, log )
        , test "merging joins covered periods" <|
            \_ ->
                Screen.merge { events = [], covered = [ { start = 0, end = 10 } ] } { events = [], covered = [ { start = 5, end = 20 }, { start = 30, end = 40 } ] }
                    |> .covered
                    |> Expect.equal [ { start = 0, end = 20 }, { start = 30, end = 40 } ]
        , test "sessions run from on to off; an open one runs until now" <|
            \_ ->
                Screen.sessions input.now (input.log.events ++ [ { time = iso "2026-10-04T22:00:00+02:00", kind = On } ])
                    |> Expect.equal
                        [ { start = iso "2026-10-04T21:30:00+02:00", end = iso "2026-10-04T23:10:00+02:00" }
                        , { start = iso "2026-10-05T07:00:00+02:00", end = input.now }
                        ]
        , test "day stats: total, after 21:00 and 22:00, and the hour before bed" <|
            \_ ->
                Screen.dayStats input (Just (iso "2026-10-04T23:30:00+02:00")) (day "2026-10-04")
                    |> Expect.equal { total = Just 100, after21 = Just 100, after22 = Just 70, beforeBed = Just 40 }
        , test "days the log doesn't cover are unknown, not zero" <|
            \_ ->
                Screen.dayStats input Nothing (day "2026-10-02")
                    |> Expect.equal { total = Nothing, after21 = Nothing, after22 = Nothing, beforeBed = Nothing }
        , test "today counts up to the log's last copy, not up to this moment" <|
            \_ ->
                Screen.dayStats { input | now = input.now + 5000 } Nothing (day "2026-10-05")
                    |> .total
                    |> Expect.equal (Just 60)
        , test "conditions need 15 minutes" <|
            \_ ->
                Screen.conditions input (\_ -> Just (iso "2026-10-04T23:30:00+02:00")) [ day "2026-10-04" ]
                    |> List.map (\c -> ( c.name, List.map Tuple.second (Dict.toList c.days) ))
                    |> Expect.equal [ ( "screen after 22:00 (Mac)", [ True ] ), ( "screen in the hour before bed (Mac)", [ True ] ) ]
        ]
