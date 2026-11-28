module CaloriesLogTest exposing (suite)

import Calories.Log as Log exposing (Log)
import Expect
import Helpers exposing (day)
import Atlas.Tags as Tags
import Test exposing (Test, describe, test)


draft : String -> String -> Int -> Log.Draft
draft d food grams =
    { day = day d
    , food = food
    , grams = grams
    , loggedOn = day d
    , loggedAt = Just (Tags.clockFromMinutes (8 * 60))
    }


foods : Log -> List ( String, Int )
foods log =
    Log.liveEntries log |> List.map (\e -> ( e.food, e.grams ))


ids : Log -> List String
ids log =
    Log.liveEntries log |> List.map .id


roundTrip : Log -> Result String Log
roundTrip =
    Log.serializeFile >> Log.parseFile


export : String
export =
    """{ "version": 1, "exportedOn": "2026-10-09", "days": [
  { "date": "2026-10-08", "activeCalories": 420, "bodyWeightGrams": null, "comment": "",
    "entries": [
      { "id": 7, "food": "Banane (ohne Schale)", "grams": 65, "enteredOn": "2026-10-08", "enteredAtMinute": 450 },
      { "id": 8, "food": "Butter", "grams": 10, "enteredOn": null, "enteredAtMinute": null }
    ] },
  { "date": "2026-10-09", "activeCalories": null, "bodyWeightGrams": 72400, "comment": "late dinner", "entries": [] }
] }"""


suite : Test
suite =
    describe "Calories.Log"
        [ describe "edits"
            [ test "a preset's items get distinct ids" <|
                \_ ->
                    Log.empty
                        |> Log.addEntries 100 "abc" [ draft "2026-10-01" "Cornflakes" 60, draft "2026-10-01" "Milch" 300 ]
                        |> ids
                        |> List.sort
                        |> Expect.equal [ "abc-1", "abc-2" ]
            , test "a single entry keeps the id as given" <|
                \_ ->
                    Log.empty
                        |> Log.addEntries 100 "abc" [ draft "2026-10-01" "Apfel" 150 ]
                        |> ids
                        |> Expect.equal [ "abc" ]
            , test "removing leaves a tombstone that wins over the older copy" <|
                \_ ->
                    let
                        added =
                            Log.addEntries 100 "a" [ draft "2026-10-01" "Apfel" 150 ] Log.empty

                        removed =
                            Log.removeEntry 50 "a" added
                    in
                    ( foods removed, foods (Log.merge added removed), foods (Log.merge removed added) )
                        |> Expect.equal ( [], [], [] )
            , test "setting a value replaces it, and clearing it hides it" <|
                \_ ->
                    Log.empty
                        |> Log.setValue 100 (day "2026-10-01") (Log.Weight (Just 72000))
                        |> Log.setValue 100 (day "2026-10-01") (Log.Weight (Just 71800))
                        |> (\log -> ( Log.values log, Log.values (Log.setValue 90 (day "2026-10-01") (Log.Weight Nothing) log) ))
                        |> Expect.equal ( [ ( day "2026-10-01", Log.Weight (Just 71800) ) ], [] )
            ]
        , describe "merge"
            [ test "keeps entries from both devices" <|
                \_ ->
                    Log.merge
                        (Log.addEntries 100 "phone" [ draft "2026-10-01" "Apfel" 150 ] Log.empty)
                        (Log.addEntries 101 "mac" [ draft "2026-10-01" "Butter" 10 ] Log.empty)
                        |> foods
                        |> List.sort
                        |> Expect.equal [ ( "Apfel", 150 ), ( "Butter", 10 ) ]
            , test "the newer value of a field wins, whichever side it is on" <|
                \_ ->
                    let
                        older =
                            Log.setValue 100 (day "2026-10-01") (Log.Comment "older") Log.empty

                        newer =
                            Log.setValue 200 (day "2026-10-01") (Log.Comment "newer") Log.empty
                    in
                    ( Log.values (Log.merge older newer), Log.values (Log.merge newer older) )
                        |> Expect.equal
                            ( [ ( day "2026-10-01", Log.Comment "newer" ) ]
                            , [ ( day "2026-10-01", Log.Comment "newer" ) ]
                            )
            , test "fields of one day merge independently" <|
                \_ ->
                    Log.merge
                        (Log.setValue 100 (day "2026-10-01") (Log.Weight (Just 72000)) Log.empty)
                        (Log.setValue 200 (day "2026-10-01") (Log.Active (Just 500)) Log.empty)
                        |> Log.values
                        |> List.length
                        |> Expect.equal 2
            ]
        , describe "file"
            [ test "survives a round trip, tombstones included" <|
                \_ ->
                    let
                        log =
                            Log.empty
                                |> Log.addEntries 100 "a" [ draft "2026-10-01" "Apfel" 150 ]
                                |> Log.addEntries 101 "b" [ draft "2026-10-02" "Butter" 10 ]
                                |> Log.removeEntry 102 "a"
                                |> Log.setValue 103 (day "2026-10-01") (Log.Comment "hello")
                    in
                    roundTrip log |> Expect.equal (Ok (Log.merge Log.empty log))
            , test "a file that isn't a calorie log is an error" <|
                \_ ->
                    Log.parseFile "{\"schema\": 1, \"tags\": []}"
                        |> Expect.err
            , test "changedDays names the days an edit touched" <|
                \_ ->
                    let
                        before =
                            Log.addEntries 100 "a" [ draft "2026-10-01" "Apfel" 150 ] Log.empty
                    in
                    Log.changedDays before (Log.setValue 200 (day "2026-10-03") (Log.Weight (Just 72000)) before)
                        |> Expect.equal [ day "2026-10-03" ]
            ]
        , describe "fromExport"
            [ test "reads entries, measurements and comments" <|
                \_ ->
                    Log.fromExport export
                        |> Result.map (\log -> ( foods log, Log.values log ))
                        |> Expect.equal
                            (Ok
                                ( [ ( "Butter", 10 ), ( "Banane (ohne Schale)", 65 ) ]
                                , [ ( day "2026-10-08", Log.Active (Just 420) )
                                  , ( day "2026-10-09", Log.Comment "late dinner" )
                                  , ( day "2026-10-09", Log.Weight (Just 72400) )
                                  ]
                                )
                            )
            , test "importing twice changes nothing, and later deletions stay deleted" <|
                \_ ->
                    case Log.fromExport export of
                        Ok imported ->
                            let
                                edited =
                                    Log.removeEntry 1000 "lamdera-7" imported
                            in
                            Log.merge edited imported
                                |> Expect.equal edited

                        Err e ->
                            Expect.fail e
            ]
        ]
