module CheckInsTest exposing (suite)

import Atlas.CheckIns as CheckIns
import Atlas.Moods exposing (Mood)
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
    { checkIns = CheckIns.parse (file entries), moods = [], zone = berlin }


{-| A mood check-in on the 8th of December 2026, at an hour in UTC.
-}
moodAt : Int -> Int -> Mood
moodAt hour mood =
    let
        time =
            1796688000000 + hour * 3600000
    in
    { id = String.fromInt time, time = time, mood = mood, feelings = [ { name = "calm", strength = Nothing } ], note = "", updatedAt = time, deleted = False }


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
                    |> Expect.equal [ ( Just 4, "Slept well", Nothing ), ( Just 2, "", Just "Take a walk" ) ]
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
                    |> Expect.equal (Just { energy = Just 3, tiredness = Just 3, mood = Just 3.7, stress = Just 2, feelings = [] })
        , test "averages mood check-ins together with Dragonglass's moods" <|
            \_ ->
                let
                    surveys =
                        input [ entry "a" "2026-12-08T08:00:00.000Z" 4 3 [] ]
                in
                CheckIns.dayMeans { surveys | moods = [ moodAt 12 5, moodAt 18 4, moodAt 40 1 ] } (day "2026-12-08")
                    |> Expect.equal (Just { energy = Just 4, tiredness = Just 3, mood = Just 4, stress = Just 2, feelings = [ "calm" ] })
        , test "leaves out the mood a quick look carried over, unless the day has no other" <|
            \_ ->
                let
                    quickLook =
                        input [ entry "q" "2026-12-08T08:00:00.000Z" 4 3 [ ( "quick", E.bool True ) ] ]

                    mood checkIns =
                        CheckIns.dayMeans checkIns (day "2026-12-08") |> Maybe.andThen .mood
                in
                ( mood { quickLook | moods = [ moodAt 12 1 ] }, mood quickLook )
                    |> Expect.equal ( Just 1, Just 3 )
        , test "has only a mood on a day with mood check-ins alone" <|
            \_ ->
                CheckIns.dayMeans { checkIns = [], moods = [ moodAt 12 2 ], zone = berlin } (day "2026-12-08")
                    |> Expect.equal (Just { energy = Nothing, tiredness = Nothing, mood = Just 2, stress = Nothing, feelings = [ "calm" ] })
        , test "counts only what was said, and the feelings from both dialogs" <|
            \_ ->
                let
                    both =
                        input
                            [ entry "a"
                                "2026-12-08T08:00:00.000Z"
                                4
                                5
                                [ ( "unsaid", E.list E.string [ "energy", "tiredness", "stress" ] )
                                , ( "moment", E.bool True )
                                , ( "feelings", E.list E.string [ "angst" ] )
                                , ( "strengths", E.object [ ( "angst", E.int 7 ) ] )
                                ]
                            ]
                in
                CheckIns.dayMeans { both | moods = [ moodAt 12 2 ] } (day "2026-12-08")
                    |> Expect.equal (Just { energy = Nothing, tiredness = Nothing, mood = Just 3.5, stress = Nothing, feelings = [ "calm", "angst" ] })
        , test "writes the star's feelings as German nouns, each once" <|
            \_ ->
                let
                    feeling name strength =
                        { name = name, strength = Just strength }

                    calm =
                        moodAt 18 4
                in
                CheckIns.dayMeans { checkIns = [], moods = [ { calm | id = "a", feelings = [ feeling "ärger" 3, feeling "angst" 8 ] }, { calm | feelings = [ feeling "angst" 2 ] } ], zone = berlin } (day "2026-12-08")
                    |> CheckIns.properties
                    |> List.filterMap (\( key, value ) -> Maybe.map (E.encode 0 >> Tuple.pair key) value)
                    |> Expect.equal [ ( "atlas_mood", "4" ), ( "atlas_feelings", "[\"Ärger\",\"Angst\"]" ) ]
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
                        ( [ ( "atlas_energy", Just "4" ), ( "atlas_tiredness", Just "3" ), ( "atlas_mood", Just "3" ), ( "atlas_stress", Just "2" ), ( "atlas_feelings", Nothing ) ]
                        , [ ( "atlas_energy", Nothing ), ( "atlas_tiredness", Nothing ), ( "atlas_mood", Nothing ), ( "atlas_stress", Nothing ), ( "atlas_feelings", Nothing ) ]
                        )
        ]
