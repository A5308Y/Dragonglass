module CheckInsTest exposing (suite)

import Atlas.CheckIns as CheckIns
import Atlas.Zone as Zone
import Expect
import Helpers exposing (day)
import Json.Encode as E
import Test exposing (Test, describe, test)


{-| Berlin in winter: UTC+1 throughout.
-}
berlin : Zone.Zone
berlin =
    Zone.fromEras [ { start = 0, offset = 60 } ]


{-| An entry as Dragonglass writes it.
-}
entry : String -> String -> Int -> Int -> List ( String, E.Value ) -> E.Value
entry id at energy mood extra =
    E.object
        ([ ( "id", E.string id )
         , ( "at", E.string at )
         , ( "energy", E.int energy )
         , ( "tiredness", E.int 3 )
         , ( "mood", E.int mood )
         , ( "stress", E.int 2 )
         , ( "available", E.string "1h" )
         , ( "hungry", E.bool False )
         , ( "thirsty", E.bool True )
         , ( "restless", E.bool False )
         , ( "note", E.string "" )
         , ( "health", E.object [] )
         , ( "rankedBy", E.string "rules" )
         , ( "chosen", E.null )
         , ( "dismissed", E.list identity [] )
         , ( "updatedAt", E.string at )
         , ( "deleted", E.bool False )
         ]
            ++ extra
        )


file : List E.Value -> String
file entries =
    E.encode 0 (E.object [ ( "schema", E.int 1 ), ( "entries", E.list identity entries ) ])


input : List E.Value -> CheckIns.Input
input entries =
    { checkIns = CheckIns.parse (file entries), zone = berlin }


suite : Test
suite =
    describe "Check-ins"
        [ test "reads Dragonglass's entries oldest first, without tombstones or entries that don't read" <|
            \_ ->
                CheckIns.parse
                    (file
                        [ entry "b" "2026-12-08T15:00:00.000Z" 2 4 [ ( "chosen", E.object [ ( "bucket", E.string "body" ), ( "ref", E.string "walk" ), ( "title", E.string "Take a walk" ) ] ) ]
                        , entry "a" "2026-12-08T08:00:00.000Z" 4 3 [ ( "note", E.string "Slept well" ) ]
                        , entry "gone" "2026-12-08T09:00:00.000Z" 4 3 [ ( "deleted", E.bool True ) ]
                        , entry "broken" "2026-12-08T10:00:00.000Z" 9 3 []
                        , E.object [ ( "id", E.string "odd" ) ]
                        ]
                    )
                    |> List.map (\c -> ( c.energy, c.note, c.chosen ))
                    |> Expect.equal [ ( 4, "Slept well", Nothing ), ( 2, "", Just "Take a walk" ) ]
        , test "is empty for a file that isn't JSON" <|
            \_ ->
                CheckIns.parse "not json" |> Expect.equal []
        , test "counts a check-in before 4:00 for the evening before" <|
            \_ ->
                -- 02:30 local on the 9th, 01:30 UTC.
                CheckIns.parse (file [ entry "late" "2026-12-09T01:30:00.000Z" 2 2 [] ])
                    |> List.map (\c -> CheckIns.dayOf berlin c.time)
                    |> Expect.equal [ day "2026-12-08" ]
        , test "averages the day's check-ins to one decimal" <|
            \_ ->
                CheckIns.dayMeans
                    (input
                        [ entry "a" "2026-12-08T08:00:00.000Z" 4 3 []
                        , entry "b" "2026-12-08T15:00:00.000Z" 2 4 []
                        , entry "c" "2026-12-08T20:00:00.000Z" 3 4 []
                        , entry "next" "2026-12-09T08:00:00.000Z" 5 5 []
                        ]
                    )
                    (day "2026-12-08")
                    |> Expect.equal (Just { count = 3, energy = 3, tiredness = 3, mood = 3.7, stress = 2 })
        , test "gives the daily-note properties, and removes them on a day without check-ins" <|
            \_ ->
                let
                    checkIns =
                        input [ entry "a" "2026-12-08T08:00:00.000Z" 4 3 [] ]

                    encoded d =
                        CheckIns.properties (CheckIns.dayMeans checkIns (day d))
                            |> List.map (Tuple.mapSecond (Maybe.map (E.encode 0)))
                in
                ( encoded "2026-12-08", encoded "2026-12-09" )
                    |> Expect.equal
                        ( [ ( "atlas_energy", Just "4" ), ( "atlas_tiredness", Just "3" ), ( "atlas_mood", Just "3" ), ( "atlas_stress", Just "2" ) ]
                        , [ ( "atlas_energy", Nothing ), ( "atlas_tiredness", Nothing ), ( "atlas_mood", Nothing ), ( "atlas_stress", Nothing ) ]
                        )
        ]
