port module Core exposing (main)

{-| The plugin's rules, run headless. The TypeScript host sends
`{ id, op, payload }` and gets back `{ id, ok }` or `{ id, error }`.

The host does everything that touches Obsidian, the file system or the
network; every decision about the data is made here.

-}

import Json.Decode as D
import Json.Encode as E
import Oura.Day as Day
import Oura.Store as Store
import Oura.Sync as Sync


port requests : (D.Value -> msg) -> Sub msg


port responses : E.Value -> Cmd msg


main : Program () () D.Value
main =
    Platform.worker
        { init = \_ -> ( (), Cmd.none )
        , update = \request model -> ( model, responses (respond request) )
        , subscriptions = \_ -> requests identity
        }


respond : D.Value -> E.Value
respond request =
    let
        id =
            D.decodeValue (D.field "id" D.int) request |> Result.withDefault -1

        result =
            case D.decodeValue (D.field "op" D.string) request of
                Ok op ->
                    case handler op of
                        Just decoder ->
                            case D.decodeValue (D.field "payload" decoder) request of
                                Ok outcome ->
                                    outcome

                                Err err ->
                                    Err ("Bad payload for " ++ op ++ ": " ++ D.errorToString err)

                        Nothing ->
                            Err ("Unknown operation: " ++ op)

                Err _ ->
                    Err "Request without op"
    in
    case result of
        Ok value ->
            E.object [ ( "id", E.int id ), ( "ok", value ) ]

        Err message ->
            E.object [ ( "id", E.int id ), ( "error", E.string message ) ]


{-| Each operation decodes its payload into its outcome.
-}
handler : String -> Maybe (D.Decoder (Result String E.Value))
handler op =
    case op of
        "importPlan" ->
            Just importPlan

        "applyMonth" ->
            Just applyMonth

        _ ->
            Nothing



-- IMPORT


importPlan : D.Decoder (Result String E.Value)
importPlan =
    D.map4
        (\today lastSync initialDays overlapDays ->
            let
                window =
                    Sync.syncWindow { today = today, lastSync = lastSync, initialDays = initialDays, overlapDays = overlapDays }
            in
            Ok
                (E.object
                    [ ( "window", Day.encodeRange window )
                    , ( "months", E.list Day.encodeMonth (Day.monthsIn window) )
                    , ( "requests", E.list Sync.encodeRequest (Sync.plan window) )
                    ]
                )
        )
        (D.field "today" Day.decoder)
        (D.field "lastSyncDay" (D.nullable Day.decoder))
        (D.field "initialDays" D.int)
        (D.field "overlapDays" D.int)


{-| Fold the fetched collections into one month file. Collections missing from
`fetched` (because their fetch failed) are left as they are.
-}
applyMonth : D.Decoder (Result String E.Value)
applyMonth =
    D.map4
        (\month existing window fetched ->
            let
                current =
                    case existing of
                        Just text ->
                            Store.parse month text

                        Nothing ->
                            Ok (Store.empty month)

                apply file =
                    List.foldl
                        (\( name, list ) acc ->
                            case Store.collectionFromName name of
                                Just collection ->
                                    Store.applyWindow collection window list acc

                                Nothing ->
                                    acc
                        )
                        file
                        fetched
            in
            current
                |> Result.map
                    (\file ->
                        let
                            text =
                                Store.serialize (apply file)
                        in
                        E.object
                            [ ( "text", E.string text )
                            , ( "changed", E.bool (Just text /= existing) )
                            ]
                    )
        )
        (D.field "month" Day.monthDecoder)
        (D.field "existing" (D.nullable D.string))
        (D.field "window" Day.rangeDecoder)
        (D.field "fetched" (D.keyValuePairs (D.list D.value)))
