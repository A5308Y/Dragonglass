module Calories.Log exposing
    ( Draft
    , Entry
    , Log
    , Value(..)
    , addEntries
    , changedDays
    , decoder
    , empty
    , encode
    , fromExport
    , liveEntries
    , merge
    , parseFile
    , removeEntry
    , serializeFile
    , setValue
    , values
    )

{-| The calorie log: Life Atlas/calories.json.

Like the tags file it is edited from several devices through file sync, so it
is a last-writer-wins map that two copies can be merged into without a common
base. Entries are keyed by id and deleted ones stay as tombstones. A day's
weight, active calories and comment are one record each, keyed by day and
field; clearing one stores an empty value rather than removing the record.

-}

import Dict exposing (Dict)
import Json.Decode as D
import Json.Encode as E
import Atlas.Day as Day exposing (Day)
import Atlas.Tags as Tags
import Set


type alias Log =
    { entries : List Entry
    , values : List DayValue
    }


{-| A logged portion. `loggedOn` and `loggedAt` say when it was entered, which
is not necessarily when it was eaten: an entry added for an earlier day was
logged later. Either may be missing on entries from the Lamdera app.
-}
type alias Entry =
    { id : String
    , day : Day
    , food : String
    , grams : Int
    , loggedOn : Maybe Day
    , loggedAt : Maybe Tags.Clock
    , updatedAt : Int
    , deleted : Bool
    }


{-| An entry as logged in the view; the core adds id and timestamp.
-}
type alias Draft =
    { day : Day
    , food : String
    , grams : Int
    , loggedOn : Day
    , loggedAt : Maybe Tags.Clock
    }


{-| Weight in grams, active calories in kcal. `Nothing` and "" clear the value.
-}
type Value
    = Weight (Maybe Int)
    | Active (Maybe Int)
    | Comment String


type alias DayValue =
    { day : Day
    , value : Value
    , updatedAt : Int
    }


empty : Log
empty =
    { entries = [], values = [] }


liveEntries : Log -> List Entry
liveEntries log =
    List.filter (not << .deleted) log.entries


{-| The current value of each field that has one, cleared fields left out.
-}
values : Log -> List ( Day, Value )
values log =
    log.values
        |> List.filter (\v -> not (isCleared v.value))
        |> List.map (\v -> ( v.day, v.value ))


isCleared : Value -> Bool
isCleared value =
    case value of
        Weight w ->
            w == Nothing

        Active a ->
            a == Nothing

        Comment c ->
            c == ""


fieldName : Value -> String
fieldName value =
    case value of
        Weight _ ->
            "weight"

        Active _ ->
            "active"

        Comment _ ->
            "comment"


valueKey : DayValue -> String
valueKey v =
    Day.toString v.day ++ "/" ++ fieldName v.value



-- MERGING


{-| Keep the newer version of every entry and day value. Ties go to the
tombstone, then to a stable order, so both sides of a merge agree.
-}
merge : Log -> Log -> Log
merge a b =
    { entries =
        newest .id entryWins (a.entries ++ b.entries)
            |> List.sortBy entryOrder
    , values =
        newest valueKey valueWins (a.values ++ b.values)
            |> List.sortBy (\v -> ( Day.toInt v.day, fieldName v.value ))
    }


newest : (a -> String) -> (a -> a -> Bool) -> List a -> List a
newest key wins items =
    List.foldl
        (\item acc ->
            case Dict.get (key item) acc of
                Just current ->
                    if wins item current then
                        Dict.insert (key item) item acc

                    else
                        acc

                Nothing ->
                    Dict.insert (key item) item acc
        )
        Dict.empty
        items
        |> Dict.values


entryWins : Entry -> Entry -> Bool
entryWins candidate current =
    if candidate.updatedAt /= current.updatedAt then
        candidate.updatedAt > current.updatedAt

    else if candidate.deleted /= current.deleted then
        candidate.deleted

    else
        E.encode 0 (encodeEntry candidate) > E.encode 0 (encodeEntry current)


valueWins : DayValue -> DayValue -> Bool
valueWins candidate current =
    if candidate.updatedAt /= current.updatedAt then
        candidate.updatedAt > current.updatedAt

    else
        E.encode 0 (encodeValue candidate) > E.encode 0 (encodeValue current)


{-| By day, then in the order they were logged, so a day reads top to bottom.
-}
entryOrder : Entry -> ( Int, ( Int, Int ), String )
entryOrder e =
    ( Day.toInt e.day
    , ( Maybe.map Day.toInt e.loggedOn |> Maybe.withDefault -1
      , Maybe.map Tags.clockMinutes e.loggedAt |> Maybe.withDefault -1
      )
    , e.id
    )


{-| Days whose entries or values differ between two versions.
-}
changedDays : Log -> Log -> List Day
changedDays before after =
    let
        keyed log =
            List.map (\e -> ( E.encode 0 (encodeEntry e), e.day )) log.entries
                ++ List.map (\v -> ( E.encode 0 (encodeValue v), v.day )) log.values

        keys =
            keyed >> List.map Tuple.first >> Set.fromList

        onlyIn log other =
            List.filter (\( key, _ ) -> not (Set.member key (keys other))) (keyed log)
    in
    (onlyIn before after ++ onlyIn after before)
        |> List.map (\( _, day ) -> ( Day.toInt day, day ))
        |> Dict.fromList
        |> Dict.values



-- EDITS


{-| A stamp strictly newer than `previous`, even if the clock went backwards.
-}
stamp : Int -> Maybe Int -> Int
stamp now previous =
    case previous of
        Just p ->
            max now (p + 1)

        Nothing ->
            now


{-| Several entries at once, as a preset logs them. With more than one, the
ids get a suffix so they stay distinct.
-}
addEntries : Int -> String -> List Draft -> Log -> Log
addEntries now newId drafts log =
    let
        idFor index =
            if List.length drafts == 1 then
                newId

            else
                newId ++ "-" ++ String.fromInt (index + 1)

        added =
            List.indexedMap
                (\index draft ->
                    { id = idFor index
                    , day = draft.day
                    , food = draft.food
                    , grams = draft.grams
                    , loggedOn = Just draft.loggedOn
                    , loggedAt = draft.loggedAt
                    , updatedAt = now
                    , deleted = False
                    }
                )
                drafts
    in
    merge log { entries = added, values = [] }


removeEntry : Int -> String -> Log -> Log
removeEntry now id log =
    case List.filter (\e -> e.id == id) log.entries of
        e :: _ ->
            merge log { entries = [ { e | deleted = True, updatedAt = stamp now (Just e.updatedAt) } ], values = [] }

        [] ->
            log


setValue : Int -> Day -> Value -> Log -> Log
setValue now day value log =
    let
        new =
            { day = day, value = value, updatedAt = now }

        previous =
            log.values
                |> List.filter (\v -> valueKey v == valueKey new)
                |> List.head
                |> Maybe.map .updatedAt
    in
    merge log { entries = [], values = [ { new | updatedAt = stamp now previous } ] }



-- JSON


decoder : D.Decoder Log
decoder =
    D.map2 Log
        (D.field "entries" (lenientList entryDecoder))
        (D.field "days" (lenientList valueDecoder))


{-| Malformed records are dropped rather than failing the whole file.
-}
lenientList : D.Decoder a -> D.Decoder (List a)
lenientList item =
    D.list (D.oneOf [ D.map Just item, D.succeed Nothing ])
        |> D.map (List.filterMap identity)


entryDecoder : D.Decoder Entry
entryDecoder =
    D.map8 Entry
        (D.field "id" D.string |> D.andThen nonEmpty)
        (D.field "day" Day.decoder)
        (D.field "food" D.string)
        (D.field "grams" D.int)
        (D.field "loggedOn" (D.nullable Day.decoder))
        (D.field "loggedAt" (D.nullable clockDecoder))
        (D.field "updatedAt" D.int)
        (D.field "deleted" D.bool)


valueDecoder : D.Decoder DayValue
valueDecoder =
    D.map3 DayValue
        (D.field "day" Day.decoder)
        (D.field "field" D.string
            |> D.andThen
                (\field ->
                    case field of
                        "weight" ->
                            D.field "value" (D.nullable D.int) |> D.map Weight

                        "active" ->
                            D.field "value" (D.nullable D.int) |> D.map Active

                        "comment" ->
                            D.field "value" D.string |> D.map Comment

                        _ ->
                            D.fail ("Unknown field " ++ field)
                )
        )
        (D.field "updatedAt" D.int)


clockDecoder : D.Decoder Tags.Clock
clockDecoder =
    D.string
        |> D.andThen
            (\s ->
                case Tags.clockFromString s of
                    Just c ->
                        D.succeed c

                    Nothing ->
                        D.fail ("Not a time: " ++ s)
            )


nonEmpty : String -> D.Decoder String
nonEmpty s =
    if s == "" then
        D.fail "empty"

    else
        D.succeed s


encode : Log -> E.Value
encode log =
    E.object
        [ ( "entries", E.list encodeEntry log.entries )
        , ( "days", E.list encodeValue log.values )
        ]


encodeEntry : Entry -> E.Value
encodeEntry e =
    E.object
        [ ( "id", E.string e.id )
        , ( "day", Day.encode e.day )
        , ( "food", E.string e.food )
        , ( "grams", E.int e.grams )
        , ( "loggedOn", nullable Day.encode e.loggedOn )
        , ( "loggedAt", nullable (Tags.clockToString >> E.string) e.loggedAt )
        , ( "updatedAt", E.int e.updatedAt )
        , ( "deleted", E.bool e.deleted )
        ]


encodeValue : DayValue -> E.Value
encodeValue v =
    E.object
        [ ( "day", Day.encode v.day )
        , ( "field", E.string (fieldName v.value) )
        , ( "value"
          , case v.value of
                Weight w ->
                    nullable E.int w

                Active a ->
                    nullable E.int a

                Comment c ->
                    E.string c
          )
        , ( "updatedAt", E.int v.updatedAt )
        ]


nullable : (a -> E.Value) -> Maybe a -> E.Value
nullable f =
    Maybe.map f >> Maybe.withDefault E.null


{-| A file that isn't a calorie log is an error, so it is never overwritten.
-}
parseFile : String -> Result String Log
parseFile text =
    let
        file =
            D.field "schema" D.int
                |> D.andThen
                    (\schema ->
                        if schema == 1 then
                            decoder

                        else
                            D.fail "unknown schema"
                    )
    in
    D.decodeString file text
        |> Result.map (merge empty)
        |> Result.mapError (\_ -> "Unrecognised calorie log")


{-| One record per line, so a sync conflict between two devices stays readable.
-}
serializeFile : Log -> String
serializeFile log =
    let
        sorted =
            merge empty log

        list items =
            case items of
                [] ->
                    "[]"

                _ ->
                    "[\n    " ++ String.join ",\n    " (List.map (E.encode 0) items) ++ "\n  ]"
    in
    "{\n  \"schema\": 1,\n  \"entries\": "
        ++ list (List.map encodeEntry sorted.entries)
        ++ ",\n  \"days\": "
        ++ list (List.map encodeValue sorted.values)
        ++ "\n}\n"



-- IMPORT


{-| The JSON exported by the Lamdera app. Ids and timestamps are fixed, so
importing the same file again changes nothing, and anything edited or deleted
here since stays that way.
-}
fromExport : String -> Result String Log
fromExport text =
    let
        importedAt =
            1

        exportEntry day =
            D.map5
                (\id food grams loggedOn loggedAt ->
                    { id = "lamdera-" ++ String.fromInt id
                    , day = day
                    , food = food
                    , grams = grams
                    , loggedOn = loggedOn
                    , loggedAt = Maybe.map Tags.clockFromMinutes loggedAt
                    , updatedAt = importedAt
                    , deleted = False
                    }
                )
                (D.field "id" D.int)
                (D.field "food" D.string)
                (D.field "grams" D.int)
                (D.field "enteredOn" (D.nullable Day.decoder))
                (D.field "enteredAtMinute" (D.nullable D.int))

        exportDay =
            D.field "date" Day.decoder
                |> D.andThen
                    (\day ->
                        D.map4
                            (\entries active weight comment ->
                                { entries = entries
                                , values =
                                    [ Active active, Weight weight, Comment comment ]
                                        |> List.filter (not << isCleared)
                                        |> List.map (\value -> { day = day, value = value, updatedAt = importedAt })
                                }
                            )
                            (D.field "entries" (D.list (exportEntry day)))
                            (D.field "activeCalories" (D.nullable D.int))
                            (D.field "bodyWeightGrams" (D.nullable D.int))
                            (D.field "comment" D.string)
                    )

        file =
            D.field "version" D.int
                |> D.andThen
                    (\version ->
                        if version == 1 then
                            D.field "days" (D.list exportDay)

                        else
                            D.fail "unknown version"
                    )
    in
    D.decodeString file text
        |> Result.map (List.foldl merge empty)
        |> Result.mapError (\_ -> "Not a calorie export from the Lamdera app")
