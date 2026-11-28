module Atlas.Tags exposing
    ( Clock
    , Draft
    , Span
    , Tag
    , changedDays
    , clockFromMinutes
    , clockFromString
    , clockMinutes
    , clockToString
    , colorSlot
    , decoder
    , draftDecoder
    , encode
    , formatSpan
    , live
    , merge
    , normalizeType
    , onDay
    , parseFile
    , parseSpan
    , remove
    , save
    , serializeFile
    , spanInput
    , types
    )

{-| Time-slice tags: Life Atlas/tags.json.

The file can be edited from several devices through file sync, so it is a
last-writer-wins map: every tag carries `updatedAt`, deletions stay as
tombstones, and merging two copies keeps the newer version of each tag.
Merging is commutative and idempotent, so no common base copy is needed.

-}

import Dict
import Json.Decode as D
import Json.Encode as E
import Atlas.Day as Day exposing (Day)
import Set


{-| Local wall-clock time, minutes after midnight.
-}
type Clock
    = Clock Int


type alias Tag =
    { id : String
    , tagType : String

    -- The day the activity happened; it is compared with the night after it.
    , day : Day
    , span : Span
    , note : String
    , updatedAt : Int
    , deleted : Bool
    }


{-| No start: all day. A start only: a point in time. An end before the start
runs past midnight.
-}
type alias Span =
    { start : Maybe Clock, end : Maybe Clock }


{-| A tag as entered in the dialog; the host adds id and timestamp.
-}
type alias Draft =
    { id : Maybe String
    , tagType : String
    , day : Day
    , span : Span
    , note : String
    }



-- CLOCK


clockFromMinutes : Int -> Clock
clockFromMinutes m =
    Clock (modBy (24 * 60) m)


clockMinutes : Clock -> Int
clockMinutes (Clock m) =
    m


clockToString : Clock -> String
clockToString (Clock m) =
    String.padLeft 2 '0' (String.fromInt (m // 60)) ++ ":" ++ String.padLeft 2 '0' (String.fromInt (modBy 60 m))


{-| "7", "07", "730", "19:30", "1930" are all fine.
-}
clockFromString : String -> Maybe Clock
clockFromString input =
    let
        s =
            String.trim input

        build h m =
            if h >= 0 && h <= 23 && m >= 0 && m <= 59 then
                Just (Clock (h * 60 + m))

            else
                Nothing

        digits =
            String.all Char.isDigit
    in
    case String.split ":" s of
        [ h, m ] ->
            if digits h && digits m && String.length h >= 1 && String.length h <= 2 && String.length m == 2 then
                Maybe.map2 build (String.toInt h) (String.toInt m) |> Maybe.andThen identity

            else
                Nothing

        [ hm ] ->
            if not (digits hm) then
                Nothing

            else
                case String.length hm of
                    1 ->
                        String.toInt hm |> Maybe.andThen (\h -> build h 0)

                    2 ->
                        String.toInt hm |> Maybe.andThen (\h -> build h 0)

                    3 ->
                        Maybe.map2 build (String.toInt (String.left 1 hm)) (String.toInt (String.right 2 hm)) |> Maybe.andThen identity

                    4 ->
                        Maybe.map2 build (String.toInt (String.left 2 hm)) (String.toInt (String.right 2 hm)) |> Maybe.andThen identity

                    _ ->
                        Nothing

        _ ->
            Nothing



-- SPANS


{-| The dialog's time field: "" or "all day", "now", "19:00", "19-22",
"19:30 – 22:00", "now-23", "22:00 to 1:00".
-}
parseSpan : Clock -> String -> Result String Span
parseSpan now input =
    let
        text =
            String.toLower (String.trim input)

        part p =
            if String.trim p == "now" then
                Ok now

            else
                clockFromString p |> Result.fromMaybe ("Not a time: \"" ++ String.trim p ++ "\"")

        parts =
            text
                |> String.replace "–" "-"
                |> String.replace "—" "-"
                |> String.replace " to " "-"
                |> String.split "-"
    in
    if text == "" || text == "all day" || text == "day" then
        Ok { start = Nothing, end = Nothing }

    else
        case parts of
            [ one ] ->
                part one |> Result.map (\c -> { start = Just c, end = Nothing })

            [ from, to ] ->
                Result.map2
                    (\s e ->
                        if s == e then
                            { start = Just s, end = Nothing }

                        else
                            { start = Just s, end = Just e }
                    )
                    (part from)
                    (part to)

            _ ->
                Err "Use one time or a range like 19:00-22:00"


formatSpan : Span -> String
formatSpan span =
    case ( span.start, span.end ) of
        ( Nothing, _ ) ->
            "all day"

        ( Just s, Nothing ) ->
            clockToString s

        ( Just s, Just e ) ->
            clockToString s ++ "–" ++ clockToString e


{-| What to put back into the time field when editing.
-}
spanInput : Span -> String
spanInput span =
    case ( span.start, span.end ) of
        ( Nothing, _ ) ->
            ""

        ( Just s, Nothing ) ->
            clockToString s

        ( Just s, Just e ) ->
            clockToString s ++ "-" ++ clockToString e


{-| Tag types compare case-insensitively; they are stored lower-case and trimmed.
-}
normalizeType : String -> String
normalizeType input =
    input |> String.toLower |> String.words |> String.join " "



-- MERGING


{-| Keep the newer version of every tag. Ties go to the tombstone, then to a
stable order, so both sides of a merge agree.
-}
merge : List Tag -> List Tag -> List Tag
merge a b =
    List.foldl
        (\tag acc ->
            case Dict.get tag.id acc of
                Just current ->
                    if wins tag current then
                        Dict.insert tag.id tag acc

                    else
                        acc

                Nothing ->
                    Dict.insert tag.id tag acc
        )
        Dict.empty
        (a ++ b)
        |> Dict.values
        |> sort


wins : Tag -> Tag -> Bool
wins candidate current =
    if candidate.updatedAt /= current.updatedAt then
        candidate.updatedAt > current.updatedAt

    else if candidate.deleted /= current.deleted then
        candidate.deleted

    else
        E.encode 0 (encode candidate) > E.encode 0 (encode current)


sort : List Tag -> List Tag
sort =
    List.sortBy
        (\t ->
            ( Day.toInt t.day
            , Maybe.map clockMinutes t.span.start |> Maybe.withDefault -1
            , ( t.tagType, t.id )
            )
        )


live : List Tag -> List Tag
live =
    List.filter (not << .deleted)


onDay : Day -> List Tag -> List Tag
onDay day =
    live >> List.filter (\t -> t.day == day)


{-| Tag types in use, most used first, for autocomplete.
-}
types : List Tag -> List String
types tags =
    let
        count t =
            Dict.update t.tagType
                (\entry ->
                    case entry of
                        Just ( n, last ) ->
                            Just ( n + 1, max last t.updatedAt )

                        Nothing ->
                            Just ( 1, t.updatedAt )
                )
    in
    live tags
        |> List.foldl count Dict.empty
        |> Dict.toList
        |> List.sortBy (\( name, ( n, last ) ) -> ( -n, -last, name ))
        |> List.map Tuple.first


{-| Days whose tags differ between two versions.
-}
changedDays : List Tag -> List Tag -> List Day
changedDays before after =
    let
        keys =
            List.map (\t -> E.encode 0 (encode t)) >> Set.fromList

        beforeKeys =
            keys before

        afterKeys =
            keys after

        dropped =
            List.filter (\t -> not (Set.member (E.encode 0 (encode t)) afterKeys)) before

        added =
            List.filter (\t -> not (Set.member (E.encode 0 (encode t)) beforeKeys)) after
    in
    (dropped ++ added)
        |> List.map (\t -> ( Day.toInt t.day, t.day ))
        |> Dict.fromList
        |> Dict.values



-- EDITS


{-| A stamp strictly newer than the tag's current one, even if the clock went
backwards.
-}
stamp : Int -> String -> List Tag -> Int
stamp now id tags =
    case List.filter (\t -> t.id == id) tags of
        t :: _ ->
            max now (t.updatedAt + 1)

        [] ->
            now


save : Int -> String -> Draft -> List Tag -> List Tag
save now id draft tags =
    merge tags
        [ { id = id
          , tagType = normalizeType draft.tagType
          , day = draft.day
          , span = draft.span
          , note = String.trim draft.note
          , updatedAt = stamp now id tags
          , deleted = False
          }
        ]


remove : Int -> String -> List Tag -> List Tag
remove now id tags =
    case List.filter (\t -> t.id == id) tags of
        t :: _ ->
            merge tags [ { t | deleted = True, updatedAt = stamp now id tags } ]

        [] ->
            tags



-- JSON


clockDecoder : D.Decoder Clock
clockDecoder =
    D.string
        |> D.andThen
            (\s ->
                case clockFromString s of
                    Just c ->
                        if clockToString c == s then
                            D.succeed c

                        else
                            D.fail ("Not a stored time: " ++ s)

                    Nothing ->
                        D.fail ("Not a time: " ++ s)
            )


decoder : D.Decoder Tag
decoder =
    D.map7 Tag
        (D.field "id" D.string |> D.andThen nonEmpty)
        (D.field "type" D.string)
        (D.field "day" Day.decoder)
        (D.map2 Span (D.field "start" (D.nullable clockDecoder)) (D.field "end" (D.nullable clockDecoder))
            |> D.andThen
                (\span ->
                    if span.start == Nothing && span.end /= Nothing then
                        D.fail "end without start"

                    else
                        D.succeed span
                )
        )
        (D.field "note" D.string)
        (D.field "updatedAt" D.int)
        (D.field "deleted" D.bool)


nonEmpty : String -> D.Decoder String
nonEmpty s =
    if s == "" then
        D.fail "empty"

    else
        D.succeed s


encode : Tag -> E.Value
encode t =
    E.object
        [ ( "id", E.string t.id )
        , ( "type", E.string t.tagType )
        , ( "day", Day.encode t.day )
        , ( "start", maybeClock t.span.start )
        , ( "end", maybeClock t.span.end )
        , ( "note", E.string t.note )
        , ( "updatedAt", E.int t.updatedAt )
        , ( "deleted", E.bool t.deleted )
        ]


maybeClock : Maybe Clock -> E.Value
maybeClock =
    Maybe.map (clockToString >> E.string) >> Maybe.withDefault E.null


draftDecoder : D.Decoder Draft
draftDecoder =
    D.map5 Draft
        (D.field "id" (D.nullable D.string))
        (D.field "type" D.string)
        (D.field "day" Day.decoder)
        (D.map2 Span (D.field "start" (D.nullable clockDecoder)) (D.field "end" (D.nullable clockDecoder)))
        (D.field "note" D.string)


{-| Malformed entries are dropped; a file that isn't a tags file is an error,
so it is never overwritten.
-}
parseFile : String -> Result String (List Tag)
parseFile text =
    let
        entry =
            D.oneOf [ D.map Just decoder, D.succeed Nothing ]

        file =
            D.field "schema" D.int
                |> D.andThen
                    (\schema ->
                        if schema == 1 then
                            D.oneOf [ D.field "tags" (D.list entry), D.succeed [] ]

                        else
                            D.fail "unknown schema"
                    )
    in
    D.decodeString file text
        |> Result.map (List.filterMap identity >> merge [])
        |> Result.mapError (\_ -> "Unrecognised Oura tags file")


{-| One tag per line, so a sync conflict between two devices stays readable.
-}
serializeFile : List Tag -> String
serializeFile tags =
    let
        body =
            case sort tags of
                [] ->
                    "[]"

                sorted ->
                    "[\n    " ++ String.join ",\n    " (List.map (encode >> E.encode 0) sorted) ++ "\n  ]"
    in
    "{\n  \"schema\": 1,\n  \"tags\": " ++ body ++ "\n}\n"


{-| A color slot 1–8 for a tag type, always the same for the same name, so a tag
looks the same everywhere. Different tags usually differ; with more than eight
some share a color, which their labels tell apart.
-}
colorSlot : String -> Int
colorSlot tagType =
    String.foldl (\c h -> modBy 2147483647 (h * 31 + Char.toCode c)) 7 (normalizeType tagType)
        -- The high bits: the low ones depend mostly on the last letters, so
        -- similar names would collide.
        |> (\h -> h // 65536)
        |> modBy 8
        |> (+) 1
