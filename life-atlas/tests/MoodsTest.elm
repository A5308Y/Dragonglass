module MoodsTest exposing (suite)

import Atlas.Moods as Moods exposing (Mood)
import Expect
import Test exposing (Test, describe, test)


phone : List Mood
phone =
    Moods.save 1000 "phone" { mood = 4, feelings = [ { name = "angst", strength = Just 7 }, { name = "calm", strength = Nothing } ], note = " Long walk " } []


mac : List Mood
mac =
    Moods.save 2000 "mac" { mood = 2, feelings = [], note = "" } []


suite : Test
suite =
    describe "Mood check-ins"
        [ test "saves the moment, the mood and a trimmed note" <|
            \_ ->
                phone |> Expect.equal [ { id = "phone", time = 1000, mood = 4, feelings = [ { name = "angst", strength = Just 7 }, { name = "calm", strength = Nothing } ], note = "Long walk", updatedAt = 1000, deleted = False } ]
        , test "reads back what it writes" <|
            \_ ->
                Moods.parseFile (Moods.serializeFile (Moods.merge phone mac)) |> Expect.equal (Ok (Moods.merge phone mac))
        , test "keeps check-ins from two devices, whichever way they merge" <|
            \_ ->
                ( List.map .id (Moods.merge phone mac), Moods.merge phone mac == Moods.merge mac phone )
                    |> Expect.equal ( [ "phone", "mac" ], True )
        , test "a deleted check-in stays deleted when another device still has it, and its words and note are gone" <|
            \_ ->
                let
                    merged =
                        Moods.merge phone (Moods.remove 3000 "phone" phone)
                in
                ( Moods.live merged, List.map (\m -> ( m.feelings, m.note )) merged ) |> Expect.equal ( [], [ ( [], "" ) ] )
        , test "drops entries that don't read" <|
            \_ ->
                Moods.parseFile """{ "schema": 1, "moods": [ { "id": "a", "at": "2026-12-08T08:00:00Z", "mood": 3, "updatedAt": 1 }, { "id": "b", "at": 5, "mood": 9, "updatedAt": 1 } ] }"""
                    |> Result.map (List.map (\m -> ( m.id, m.time )))
                    |> Expect.equal (Ok [ ( "a", 1796716800000 ) ])
        , test "keeps the strengths when a version from before the star wrote the file without them" <|
            \_ ->
                let
                    older =
                        List.map (\m -> { m | feelings = List.map (\f -> { f | strength = Nothing }) m.feelings }) phone
                in
                ( Moods.merge phone older, Moods.merge older phone ) |> Expect.equal ( phone, phone )
        , test "keeps a feeling whose strength doesn't read" <|
            \_ ->
                Moods.parseFile """{ "schema": 1, "moods": [ { "id": "a", "at": 1, "mood": 3, "updatedAt": 1, "feelings": [ "Ärger", "scham", "angst" ], "strengths": { "Ärger": 4, "scham": 11, "angst": "x" } } ] }"""
                    |> Result.map (List.map (.feelings >> Moods.describe))
                    |> Expect.equal (Ok [ "Ärger 4, Scham, Angst" ])
        , test "tidies words, and has none in a check-in without the field" <|
            \_ ->
                Moods.parseFile """{ "schema": 1, "moods": [ { "id": "a", "at": 1, "mood": 3, "updatedAt": 1, "feelings": [ " Calm", "calm", "" ] }, { "id": "b", "at": 2, "mood": 3, "updatedAt": 1 } ] }"""
                    |> Result.map (List.map (.feelings >> List.map .name))
                    |> Expect.equal (Ok [ [ "calm" ], [] ])
        , test "doesn't take a file it doesn't know for an empty one" <|
            \_ ->
                List.map Moods.parseFile [ "not json", "{ \"schema\": 2, \"moods\": [] }", "{ \"schema\": 1 }" ]
                    |> List.all (\r -> r == Err "Unrecognised moods file")
                    |> Expect.equal True
        ]
