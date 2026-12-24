module SessionsTest exposing (suite)

import Atlas.Day as Day
import Atlas.Sessions as Sessions exposing (Kind(..))
import Atlas.Store as Store
import Atlas.Summary as Summary
import Atlas.Sync as Sync
import Dict
import Expect
import Helpers exposing (day, month)
import Json.Encode as E
import Test exposing (Test, describe, test)


workout : String -> String -> String -> List ( String, E.Value ) -> E.Value
workout on from to more =
    E.object
        ([ ( "id", E.string (on ++ from) )
         , ( "day", E.string on )
         , ( "start_datetime", E.string (on ++ "T" ++ from ++ ":00+02:00") )
         , ( "end_datetime", E.string (on ++ "T" ++ to ++ ":00+02:00") )
         ]
            ++ more
        )


run : E.Value
run =
    workout "2026-10-03"
        "18:30"
        "19:15"
        [ ( "activity", E.string "running" )
        , ( "intensity", E.string "hard" )
        , ( "calories", E.float 412.4 )
        , ( "distance", E.float 7040 )
        , ( "label", E.null )
        ]


walk : E.Value
walk =
    workout "2026-10-04" "12:00" "12:40" [ ( "activity", E.string "walking" ), ( "intensity", E.string "easy" ), ( "calories", E.null ), ( "distance", E.null ) ]


meditation : E.Value
meditation =
    workout "2026-10-04" "07:00" "07:12" [ ( "type", E.string "meditation" ), ( "mood", E.string "good" ) ]


all : List Sessions.Session
all =
    Sessions.fromRecords { workouts = [ walk, run ], sessions = [ meditation ] }


suite : Test
suite =
    describe "Atlas.Sessions"
        [ test "reads workouts and sessions in order, with what Oura knows about them" <|
            \_ ->
                all
                    |> List.map (\s -> ( s.kind, s.name, s.detail ))
                    |> Expect.equal
                        [ ( Workout, "Running", "Hard · 412 kcal · 7.0 km" )
                        , ( Mindful, "Meditation", "felt good" )
                        , ( Workout, "Walking", "Easy" )
                        ]
        , test "prefers the person's own label, and leaves out what has no end" <|
            \_ ->
                Sessions.fromRecords
                    { workouts =
                        [ workout "2026-10-03" "18:00" "19:00" [ ( "label", E.string "Tennis with Jo" ), ( "activity", E.string "tennis" ) ]
                        , E.object [ ( "day", E.string "2026-10-03" ), ( "start_datetime", E.string "2026-10-03T18:00:00+02:00" ) ]
                        ]
                    , sessions = []
                    }
                    |> List.map .name
                    |> Expect.equal [ "Tennis with Jo" ]
        , test "names activities for reading" <|
            \_ ->
                List.map Sessions.title [ "strength_training", "strengthTraining", "yoga" ]
                    |> Expect.equal [ "Strength training", "Strength training", "Yoga" ]
        , test "a nap isn't meditation" <|
            \_ ->
                Sessions.fromRecords { workouts = [], sessions = [ workout "2026-10-03" "13:00" "13:20" [ ( "type", E.string "nap" ) ] ] }
                    |> Sessions.minutes Mindful
                    |> Expect.equal Nothing
        , test "answers the report's questions on the days the ring recorded" <|
            \_ ->
                Sessions.conditions all [ day "2026-10-03", day "2026-10-04", day "2026-10-05" ]
                    |> List.map (\c -> ( c.name, Dict.values c.days ))
                    |> Expect.equal
                        [ ( "workout 20m+ (session)", [ True, False, False ] )
                        , ( "evening workout (session)", [ True, False, False ] )
                        , ( "meditation (session)", [ False, True, False ] )
                        ]
        , test "asks nothing about what never occurs" <|
            \_ ->
                Sessions.conditions [] [ day "2026-10-03" ] |> Expect.equal []
        , test "writes the day's minutes into the daily note, and nothing on a day without" <|
            \_ ->
                let
                    file =
                        Store.empty (month "2026-10")
                            |> Store.applyWindow Store.Workout { start = day "2026-10-01", end = day "2026-10-05" } [ run, walk ]
                            |> Store.applyWindow Store.Session { start = day "2026-10-01", end = day "2026-10-05" } [ meditation ]

                    written on =
                        Summary.index [ file ]
                            |> Dict.get (Day.toInt (day on))
                            |> Maybe.withDefault Summary.emptyDay
                            |> (\data -> Summary.properties data [] Nothing Nothing Nothing)
                            |> List.filter (\( key, _ ) -> key == "oura_workout" || key == "oura_meditation")
                            |> List.map (Tuple.second >> Maybe.map (E.encode 0))
                in
                List.map written [ "2026-10-03", "2026-10-04", "2026-10-05" ]
                    |> Expect.equal [ [ Just "45", Nothing ], [ Just "40", Just "12" ], [ Nothing, Nothing ] ]
        , describe "the first import of a collection added later"
            [ test "goes back to the first stored day, once, and leaves the others alone" <|
                \_ ->
                    let
                        window =
                            { start = day "2026-10-01", end = day "2026-10-08" }

                        start backfilled collection =
                            Sync.windowFor { window = window, firstStored = Just (day "2026-06-01"), backfilled = backfilled } collection
                                |> .start
                                |> Day.toString
                    in
                    [ start [] Store.Workout, start [ Store.Workout ] Store.Workout, start [ Store.Workout ] Store.Session, start [] Store.Sleep ]
                        |> Expect.equal [ "2026-06-01", "2026-10-01", "2026-06-01", "2026-10-01" ]
            , test "is the usual window in a vault without data" <|
                \_ ->
                    Sync.windowFor { window = { start = day "2026-10-01", end = day "2026-10-08" }, firstStored = Nothing, backfilled = [] } Store.Workout
                        |> .start
                        |> Day.toString
                        |> Expect.equal "2026-10-01"
            ]
        ]
