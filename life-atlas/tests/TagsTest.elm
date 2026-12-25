module TagsTest exposing (suite)

import Atlas.Day as Day
import Atlas.Tags as Tags exposing (Span, Tag)
import Expect
import Helpers exposing (day)
import Test exposing (Test, describe, test)


clock : String -> Tags.Clock
clock s =
    case Tags.clockFromString s of
        Just c ->
            c

        Nothing ->
            Debug.todo ("Bad clock in test: " ++ s)


now : Tags.Clock
now =
    clock "14:12"


span : Maybe String -> Maybe String -> Span
span s e =
    { start = Maybe.map clock s, end = Maybe.map clock e }


tag : Tag
tag =
    { id = "t1"
    , tagType = "alcohol"
    , day = day "2026-10-01"
    , span = span (Just "19:00") (Just "22:00")
    , note = ""
    , updatedAt = 100
    , deleted = False
    }


suite : Test
suite =
    describe "Atlas.Tags"
        [ describe "clockFromString"
            [ test "accepts common ways to write a time" <|
                \_ ->
                    [ "7", "19", "19:30", "1930", "730", " 07:05 " ]
                        |> List.map (Tags.clockFromString >> Maybe.map Tags.clockToString)
                        |> Expect.equal (List.map Just [ "07:00", "19:00", "19:30", "19:30", "07:30", "07:05" ])
            , test "rejects non-times" <|
                \_ ->
                    [ "24:00", "19:60", "evening", "", "1:5", "12345" ]
                        |> List.map Tags.clockFromString
                        |> Expect.equal (List.repeat 6 Nothing)
            ]
        , describe "parseSpan"
            [ test "handles all day, now, points and ranges" <|
                \_ ->
                    [ "", "all day", "now", "19", "19-22", "19:30 – 22:00", "22:00 to 1:00", "12-now" ]
                        |> List.map (Tags.parseSpan now >> Result.map Tags.formatSpan)
                        |> Expect.equal
                            (List.map Ok [ "all day", "all day", "14:12", "19:00", "19:00–22:00", "19:30–22:00", "22:00–01:00", "12:00–14:12" ])
            , test "treats an empty range as a point" <|
                \_ -> Tags.parseSpan now "19-19" |> Expect.equal (Ok (span (Just "19:00") Nothing))
            , test "explains what is wrong" <|
                \_ ->
                    [ "late", "19-25", "1-2-3" ]
                        |> List.map (Tags.parseSpan now)
                        |> Expect.equal [ Err "Not a time: \"late\"", Err "Not a time: \"25\"", Err "Use one time or a range like 19:00-22:00" ]
            ]
        , test "normalizeType trims, collapses spaces and lower-cases" <|
            \_ -> Tags.normalizeType "  Late   Meal " |> Expect.equal "late meal"
        , describe "merge"
            [ test "keeps the newer version of each tag" <|
                \_ ->
                    Tags.merge [ { tag | note = "old" } ] [ { tag | note = "new", updatedAt = 200 } ]
                        |> Expect.equal [ { tag | note = "new", updatedAt = 200 } ]
            , test "unions tags created on different devices, sorted by day" <|
                \_ ->
                    let
                        b =
                            { tag | id = "b", day = day "2026-09-30" }
                    in
                    Tags.merge [ { tag | id = "a" } ] [ b ] |> List.map .id |> Expect.equal [ "b", "a" ]
            , test "does not resurrect deleted tags" <|
                \_ ->
                    let
                        deleted =
                            { tag | deleted = True, updatedAt = 200 }
                    in
                    ( Tags.merge [ deleted ] [ tag ], Tags.merge [ tag ] [ deleted ] ) |> Expect.equal ( [ deleted ], [ deleted ] )
            , test "is commutative, also on ties" <|
                \_ ->
                    let
                        x =
                            { tag | note = "x" }

                        y =
                            { tag | note = "y" }

                        z =
                            { tag | deleted = True }
                    in
                    [ Tags.merge [ x ] [ y ] == Tags.merge [ y ] [ x ], Tags.merge [ x ] [ z ] == [ z ], Tags.merge [ z ] [ x ] == [ z ] ]
                        |> Expect.equal [ True, True, True ]
            , test "is idempotent" <|
                \_ ->
                    let
                        tags =
                            [ { tag | id = "a" }, { tag | id = "b", deleted = True } ]
                    in
                    Tags.merge tags tags |> Expect.equal (Tags.merge tags [])
            ]
        , describe "edits"
            [ test "save normalizes and stamps a new tag" <|
                \_ ->
                    Tags.save 500 "new" { id = Nothing, tagType = " Sauna ", day = day "2026-10-01", span = span Nothing Nothing, note = " hot " } []
                        |> List.map (\t -> ( t.id, t.tagType, ( t.note, t.updatedAt ) ))
                        |> Expect.equal [ ( "new", "sauna", ( "hot", 500 ) ) ]
            , test "stamps strictly newer even if the clock went backwards" <|
                \_ ->
                    Tags.save 50 "t1" { id = Just "t1", tagType = "alcohol", day = tag.day, span = tag.span, note = "edited" } [ tag ]
                        |> List.map .updatedAt
                        |> Expect.equal [ 101 ]
            , test "remove leaves a tombstone" <|
                \_ -> Tags.remove 500 "t1" [ tag ] |> Expect.equal [ { tag | deleted = True, updatedAt = 500 } ]
            ]
        , describe "types / changedDays"
            [ test "orders types by use, ignoring deleted tags" <|
                \_ ->
                    Tags.types
                        [ { tag | id = "1", tagType = "caffeine" }
                        , { tag | id = "2" }
                        , { tag | id = "3" }
                        , { tag | id = "4", tagType = "sauna", deleted = True }
                        ]
                        |> Expect.equal [ "alcohol", "caffeine" ]
            , test "reports the old and the new day of a moved tag" <|
                \_ ->
                    Tags.changedDays [ tag ] [ { tag | day = day "2026-09-30", updatedAt = 200 } ]
                        |> List.map Day.toString
                        |> Expect.equal [ "2026-09-30", "2026-10-01" ]
            ]
        , describe "colorSlot"
            [ test "is the same for the same tag, however it is typed" <|
                \_ -> ( Tags.colorSlot "alcohol", Tags.colorSlot "  Alcohol " ) |> (\( a, b ) -> Expect.equal a b)
            , test "stays within the eight colors and spreads common tags" <|
                \_ ->
                    let
                        slots =
                            List.map Tags.colorSlot [ "alcohol", "tennis", "coffee after 15:00", "sauna", "late meal", "nothing notable", "sick", "travel" ]
                    in
                    ( List.all (\s -> s >= 1 && s <= 8) slots
                    , List.length
                        (List.foldl
                            (\s acc ->
                                if List.member s acc then
                                    acc

                                else
                                    s :: acc
                            )
                            []
                            slots
                        )
                        >= 5
                    )
                        |> Expect.equal ( True, True )
            ]
        , describe "file"
            [ test "round-trips, including tombstones" <|
                \_ ->
                    let
                        tags =
                            [ { tag | id = "a" }, { tag | id = "b", span = span Nothing Nothing, deleted = True } ]
                    in
                    Tags.parseFile (Tags.serializeFile tags) |> Expect.equal (Ok (Tags.merge tags []))
            , test "writes one tag per line" <|
                \_ -> Tags.serializeFile [ tag ] |> String.lines |> List.length |> Expect.equal 7
            , test "drops malformed entries but rejects foreign files" <|
                \_ ->
                    ( Tags.parseFile "{\"schema\":1,\"tags\":[{\"id\":\"x\"}]}", Tags.parseFile "{}" )
                        |> Expect.equal ( Ok [], Err "Unrecognised Oura tags file" )
            ]
        ]
