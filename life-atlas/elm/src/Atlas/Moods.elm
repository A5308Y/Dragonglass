module Atlas.Moods exposing
    ( Draft
    , Feeling
    , Mood
    , capitalize
    , decoder
    , describe
    , distinct
    , draftDecoder
    , encode
    , encodeDraft
    , feelingNames
    , live
    , merge
    , parseFile
    , remove
    , save
    , serializeFile
    )

{-| Quick mood check-ins: Life Atlas/moods.json.

They have a file of their own rather than going into Dragonglass's check-ins: that file holds
whole surveys, so a mood alone would be read there as average energy and stress, and as the
latest check-in to suggest from. `Atlas.CheckIns` brings the two together.

Like the tags file, it is a last-writer-wins map with tombstones, so it can be edited on
several devices through file sync.

-}

import Atlas.Star as Star
import Atlas.Tags as Tags
import Atlas.Zone as Zone
import Dict exposing (Dict)
import Json.Decode as D
import Json.Encode as E


type alias Mood =
    { id : String

    -- Epoch ms.
    , time : Int

    -- 1 (low) to 5 (good), as in Dragonglass.
    , mood : Int

    -- Picked on the star (`Atlas.Star`), or words like "calm" from before it.
    , feelings : List Feeling
    , note : String
    , updatedAt : Int
    , deleted : Bool
    }


{-| The name is lower-case like a tag; the strength, 1 to 10, is there for a ray of the star only.
-}
type alias Feeling =
    { name : String, strength : Maybe Int }


{-| A check-in as entered in the dialog; the host adds id and time.
-}
type alias Draft =
    { mood : Int, feelings : List Feeling, note : String }


{-| How a word is shown.
-}
capitalize : String -> String
capitalize word =
    String.toUpper (String.left 1 word) ++ String.dropLeft 1 word


{-| For reading: "Angst 7, Trauer 3", or "Calm, happy" from before the star.
-}
describe : List Feeling -> String
describe feelings =
    feelings
        |> List.map
            (\f ->
                case f.strength of
                    Just strength ->
                        Star.label f.name ++ " " ++ String.fromInt strength

                    Nothing ->
                        Star.label f.name
            )
        |> String.join ", "
        |> capitalize


{-| Every feeling of these check-ins, each once.
-}
feelingNames : List { a | feelings : List Feeling } -> List String
feelingNames =
    List.concatMap (.feelings >> List.map .name) >> distinct



-- MERGING


{-| Keep the newer version of every check-in. Ties go to the tombstone, then to a stable
order, so both sides of a merge agree.
-}
merge : List Mood -> List Mood -> List Mood
merge a b =
    List.foldl
        (\entry acc ->
            case Dict.get entry.id acc of
                Just current ->
                    if wins entry current then
                        Dict.insert entry.id entry acc

                    else
                        acc

                Nothing ->
                    Dict.insert entry.id entry acc
        )
        Dict.empty
        (a ++ b)
        |> Dict.values
        |> List.sortBy (\m -> ( m.time, m.id ))


wins : Mood -> Mood -> Bool
wins candidate current =
    if candidate.updatedAt /= current.updatedAt then
        candidate.updatedAt > current.updatedAt

    else if candidate.deleted /= current.deleted then
        candidate.deleted

    else
        E.encode 0 (encode candidate) > E.encode 0 (encode current)


live : List Mood -> List Mood
live =
    List.filter (not << .deleted)


{-| A new check-in, for the moment it is saved.
-}
save : Int -> String -> Draft -> List Mood -> List Mood
save now id draft moods =
    merge moods
        [ { id = id
          , time = now
          , mood = draft.mood
          , feelings = draft.feelings
          , note = String.trim draft.note
          , updatedAt = now
          , deleted = False
          }
        ]


{-| The tombstone keeps no words and no note: what was deleted shouldn't stay readable in the file.
-}
remove : Int -> String -> List Mood -> List Mood
remove now id =
    List.map
        (\m ->
            if m.id == id then
                { m | deleted = True, feelings = [], note = "", updatedAt = max now (m.updatedAt + 1) }

            else
                m
        )



-- JSON


decoder : D.Decoder Mood
decoder =
    D.map7 Mood
        (D.field "id" D.string)
        (D.field "at" time)
        (D.field "mood" scale)
        feelingsDecoder
        (D.oneOf [ D.field "note" D.string, D.succeed "" ])
        (D.field "updatedAt" D.int)
        (D.oneOf [ D.field "deleted" D.bool, D.succeed False ])


draftDecoder : D.Decoder Draft
draftDecoder =
    D.map3 Draft (D.field "mood" scale) feelingsDecoder (D.field "note" D.string)


{-| Each word once; none when the field is missing.
-}
feelingsDecoder : D.Decoder (List Feeling)
feelingsDecoder =
    D.map2 (\names strengths -> List.map (\name -> { name = name, strength = Dict.get name strengths }) names)
        (D.oneOf [ D.field "feelings" (D.list D.string), D.succeed [] ]
            |> D.map (List.map Tags.normalizeType >> List.filter (not << String.isEmpty) >> distinct)
        )
        (D.oneOf [ D.field "strengths" (D.dict (D.maybe D.int)), D.succeed Dict.empty ]
            |> D.map readStrengths
        )


readStrengths : Dict String (Maybe Int) -> Dict String Int
readStrengths found =
    Dict.toList found
        |> List.filterMap
            (\( name, strength ) ->
                strength
                    |> Maybe.andThen
                        (\n ->
                            if n >= 1 && n <= Star.strongest then
                                Just ( Tags.normalizeType name, n )

                            else
                                Nothing
                        )
            )
        |> Dict.fromList


distinct : List String -> List String
distinct =
    List.foldl
        (\word seen ->
            if List.member word seen then
                seen

            else
                seen ++ [ word ]
        )
        []


scale : D.Decoder Int
scale =
    D.int
        |> D.andThen
            (\n ->
                if n >= 1 && n <= 5 then
                    D.succeed n

                else
                    D.fail "Off the 1–5 scale"
            )


{-| Epoch ms, or an ISO time in a file edited by hand.
-}
time : D.Decoder Int
time =
    D.oneOf
        [ D.int
        , D.string
            |> D.andThen (Zone.isoToMillis >> Maybe.map D.succeed >> Maybe.withDefault (D.fail "Not a time"))
        ]


encode : Mood -> E.Value
encode m =
    E.object
        ([ ( "id", E.string m.id )
         , ( "at", E.int m.time )
         ]
            ++ draftFields m
            ++ [ ( "updatedAt", E.int m.updatedAt )
               , ( "deleted", E.bool m.deleted )
               ]
        )


encodeDraft : Draft -> E.Value
encodeDraft =
    draftFields >> E.object


{-| The strengths are beside the names rather than with them, so a version from before the star still reads the
names. It drops the strengths when it writes the file; `wins` then prefers the entry that has them, because
"strengths" sorts after "note". So the field is left out when there are none.
-}
draftFields : { a | mood : Int, feelings : List Feeling, note : String } -> List ( String, E.Value )
draftFields entry =
    let
        strengths =
            List.filterMap (\f -> Maybe.map (E.int >> Tuple.pair f.name) f.strength) entry.feelings
    in
    [ ( "mood", E.int entry.mood )
    , ( "feelings", E.list (.name >> E.string) entry.feelings )
    ]
        ++ (if List.isEmpty strengths then
                []

            else
                [ ( "strengths", E.object strengths ) ]
           )
        ++ [ ( "note", E.string entry.note ) ]


{-| Malformed entries are dropped; a file that isn't a moods file is an error, so it is never
overwritten.
-}
parseFile : String -> Result String (List Mood)
parseFile text =
    let
        file =
            D.field "schema" D.int
                |> D.andThen
                    (\schema ->
                        if schema == 1 then
                            D.field "moods" (D.list (D.maybe decoder))

                        else
                            D.fail "unknown schema"
                    )
    in
    D.decodeString file text
        |> Result.map (List.filterMap identity >> merge [])
        |> Result.mapError (\_ -> "Unrecognised moods file")


{-| One check-in per line, so a sync conflict between two devices stays readable.
-}
serializeFile : List Mood -> String
serializeFile moods =
    let
        body =
            case merge [] moods of
                [] ->
                    "[]"

                sorted ->
                    "[\n    " ++ String.join ",\n    " (List.map (encode >> E.encode 0) sorted) ++ "\n  ]"
    in
    "{\n  \"schema\": 1,\n  \"moods\": " ++ body ++ "\n}\n"
