module Atlas.Store exposing
    ( Collection(..)
    , MonthFile
    , Record
    , applyWindow
    , collectionFromName
    , collectionName
    , collections
    , dayOf
    , empty
    , keyOf
    , parse
    , records
    , serialize
    )

{-| The monthly cache files, Life Atlas/data/YYYY-MM.json.

Records are kept exactly as the Oura API returned them; only the key and the
day are read from them.

-}

import Atlas.Day as Day exposing (Day, Month, Range)
import Dict
import Json.Decode as D
import Json.Encode as E


type Collection
    = DailySleep
    | Sleep
    | DailyReadiness
    | DailyActivity
    | Workout
    | Session
    | HeartRate


{-| Also the order in which they are written.
-}
collections : List Collection
collections =
    [ DailySleep, Sleep, DailyReadiness, DailyActivity, Workout, Session, HeartRate ]


{-| The API path and the key in the month file.
-}
collectionName : Collection -> String
collectionName collection =
    case collection of
        DailySleep ->
            "daily_sleep"

        Sleep ->
            "sleep"

        DailyReadiness ->
            "daily_readiness"

        DailyActivity ->
            "daily_activity"

        Workout ->
            "workout"

        Session ->
            "session"

        HeartRate ->
            "heartrate"


collectionFromName : String -> Maybe Collection
collectionFromName name =
    List.filter (\c -> collectionName c == name) collections |> List.head


type alias Record =
    D.Value


{-| Heart-rate samples have no id; their timestamp is the key.
-}
keyOf : Collection -> Record -> Maybe String
keyOf collection record =
    case collection of
        HeartRate ->
            nonEmptyField "timestamp" record

        _ ->
            nonEmptyField "id" record


{-| Oura's `day` field. Heart-rate timestamps are in UTC, so a sample's day
(and month file) is its UTC date.
-}
dayOf : Collection -> Record -> Maybe Day
dayOf collection record =
    case collection of
        HeartRate ->
            nonEmptyField "timestamp" record |> Maybe.andThen (String.left 10 >> Day.fromString)

        _ ->
            nonEmptyField "day" record |> Maybe.andThen Day.fromString


nonEmptyField : String -> Record -> Maybe String
nonEmptyField name record =
    case D.decodeValue (D.field name D.string) record of
        Ok value ->
            if value == "" then
                Nothing

            else
                Just value

        Err _ ->
            Nothing



-- MONTH FILES


type MonthFile
    = MonthFile Month (List ( Collection, List Record ))


empty : Month -> MonthFile
empty month =
    MonthFile month []


records : Collection -> MonthFile -> List Record
records collection (MonthFile _ entries) =
    entries
        |> List.filter (\( c, _ ) -> c == collection)
        |> List.concatMap Tuple.second


{-| Replace everything a fetch covered. Cached records whose day falls inside
the window are dropped and the fetched ones put in their place, so records Oura
deleted or merged (a nap folded into a night) disappear too. Records outside
the window are kept. Fetched records for another month, or without a key, are
ignored.
-}
applyWindow : Collection -> Range -> List Record -> MonthFile -> MonthFile
applyWindow collection window fetched ((MonthFile month _) as file) =
    let
        keyed record =
            Maybe.map2 (\key day -> ( key, day, record ))
                (keyOf collection record)
                (dayOf collection record)

        kept =
            records collection file
                |> List.filterMap keyed
                |> List.filter (\( _, day, _ ) -> not (Day.inRange window day))

        incoming =
            fetched
                |> List.filterMap keyed
                |> List.filter (\( _, day, _ ) -> Day.monthOf day == month)

        -- Inserted in order, so a fetched record replaces a cached one with the same key.
        merged =
            List.foldl (\(( key, _, _ ) as entry) -> Dict.insert key entry) Dict.empty (kept ++ incoming)
                |> Dict.values
                |> List.sortBy (\( key, day, _ ) -> ( Day.toInt day, key ))
                |> List.map (\( _, _, record ) -> record)
    in
    setRecords collection merged file


setRecords : Collection -> List Record -> MonthFile -> MonthFile
setRecords collection list ((MonthFile month _) as file) =
    MonthFile month
        (collections
            |> List.filterMap
                (\c ->
                    let
                        l =
                            if c == collection then
                                list

                            else
                                records c file
                    in
                    if List.isEmpty l then
                        Nothing

                    else
                        Just ( c, l )
                )
        )


{-| Fails on files it doesn't recognise, so they are never overwritten.
-}
parse : Month -> String -> Result String MonthFile
parse month text =
    let
        entry pairs c =
            case List.filter (\( name, _ ) -> name == collectionName c) pairs of
                ( _, list ) :: _ ->
                    case List.filter isObject list of
                        [] ->
                            Nothing

                        objects ->
                            Just ( c, objects )

                [] ->
                    Nothing

        collectionsDecoder =
            D.keyValuePairs (D.oneOf [ D.list D.value, D.succeed [] ])
                |> D.map (\pairs -> List.filterMap (entry pairs) collections)

        fileDecoder =
            D.field "schema" D.int
                |> D.andThen
                    (\schema ->
                        if schema == 1 then
                            D.field "collections" collectionsDecoder

                        else
                            D.fail "unknown schema"
                    )
    in
    D.decodeString fileDecoder text
        |> Result.map (MonthFile month)
        |> Result.mapError (\_ -> "Unrecognised Oura month file for " ++ Day.monthToString month)


isObject : D.Value -> Bool
isObject value =
    D.decodeValue
        (D.oneOf
            [ D.list D.value |> D.map (always False)
            , D.keyValuePairs D.value |> D.map (always True)
            , D.succeed False
            ]
        )
        value
        |> Result.withDefault False


{-| One record per line: small diffs under git or file sync, and still
readable, unlike a fully pretty-printed month of heart-rate samples.
-}
serialize : MonthFile -> String
serialize (MonthFile month entries) =
    let
        section ( collection, list ) =
            "    "
                ++ E.encode 0 (E.string (collectionName collection))
                ++ ": [\n"
                ++ String.join ",\n" (List.map (\r -> "      " ++ E.encode 0 r) list)
                ++ "\n    ]"

        body =
            if List.isEmpty entries then
                "{}"

            else
                "{\n" ++ String.join ",\n" (List.map section entries) ++ "\n  }"
    in
    "{\n  \"schema\": 1,\n  \"month\": "
        ++ E.encode 0 (Day.encodeMonth month)
        ++ ",\n  \"collections\": "
        ++ body
        ++ "\n}\n"
