port module TagDialog exposing (main)

{-| Add, edit and delete the tags of one day. Runs inside an Obsidian modal;
the host saves the tags and sends the updated list back.
-}

import Atlas.Day as Day exposing (Day)
import Atlas.TagCues as TagCues exposing (Cue)
import Atlas.TagSuggestions as TagSuggestions exposing (Suggestion)
import Atlas.Tags as Tags exposing (Clock, Tag)
import Browser
import Browser.Dom as Dom
import Dict exposing (Dict)
import Html exposing (Html, button, datalist, div, form, input, option, text)
import Html.Attributes exposing (class, classList, id, list, placeholder, type_, value)
import Html.Events exposing (onClick, onInput, onSubmit)
import Json.Decode as D
import Json.Encode as E
import Kit.Date
import Kit.Ui as Ui
import Task


port tagDialogOut : E.Value -> Cmd msg


port tagDialogIn : (D.Value -> msg) -> Sub msg


main : Program D.Value Model Msg
main =
    Browser.element
        { init = init
        , update = update
        , view = view
        , subscriptions = \_ -> tagDialogIn FromHost
        }


type alias Model =
    { day : Day
    , tagType : String
    , time : String
    , note : String
    , editing : Maybe String
    , now : Clock
    , tags : List Tag

    -- The tag that marks a day as reviewed when nothing happened.
    , checkInTag : String

    -- What the days up to `day` say about themselves; empty until the host has read them.
    , cues : Dict Int (List Cue)

    -- Kept here rather than worked out in the view, which runs on every key press.
    , suggested : List Suggestion
    , problem : Maybe String
    , saving : Bool
    }


type Msg
    = SetType String
    | SetDay String
    | SetTime String
    | SetNote String
    | Submit
    | Clear
    | CheckIn
    | Edit Tag
    | Use Suggestion
    | Delete String
    | FromHost D.Value
    | NoOp


type alias Flags =
    { day : Day, time : String, now : Clock, tags : List Tag, edit : Maybe Tag, checkInTag : String }


flagsDecoder : D.Decoder Flags
flagsDecoder =
    D.map6 Flags
        (D.field "day" Day.decoder)
        (D.field "time" D.string)
        (D.field "now" D.string |> D.map (Tags.clockFromString >> Maybe.withDefault (Tags.clockFromMinutes 0)))
        (D.field "tags" (D.list Tags.decoder))
        (D.field "edit" (D.nullable Tags.decoder))
        (D.field "checkInTag" D.string)


init : D.Value -> ( Model, Cmd Msg )
init value =
    case D.decodeValue flagsDecoder value of
        Ok flags ->
            let
                model =
                    { day = flags.day
                    , tagType = ""
                    , time = flags.time
                    , note = ""
                    , editing = Nothing
                    , now = flags.now
                    , tags = flags.tags
                    , problem = Nothing
                    , saving = False
                    , checkInTag = Tags.normalizeType flags.checkInTag
                    , cues = Dict.empty
                    , suggested = []
                    }

                started =
                    case flags.edit of
                        Just tag ->
                            startEditing tag model

                        Nothing ->
                            suggestAgain model
            in
            ( started, Cmd.batch [ focusType, askForCues started.day ] )

        Err err ->
            -- Only reachable through a host bug; show it rather than a blank dialog.
            ( { day = Day.epoch
              , tagType = ""
              , time = ""
              , note = ""
              , editing = Nothing
              , now = Tags.clockFromMinutes 0
              , tags = []
              , problem = Just (D.errorToString err)
              , saving = False
              , checkInTag = "nothing notable"
              , cues = Dict.empty
              , suggested = []
              }
            , Cmd.none
            )


update : Msg -> Model -> ( Model, Cmd Msg )
update msg model =
    case msg of
        SetType s ->
            ( { model | tagType = s, problem = Nothing }, Cmd.none )

        SetDay s ->
            case Day.fromString s of
                Just day ->
                    ( suggestAgain { model | day = day }, askForCues day )

                Nothing ->
                    ( model, Cmd.none )

        SetTime s ->
            ( { model | time = s }, Cmd.none )

        SetNote s ->
            ( { model | note = s }, Cmd.none )

        Submit ->
            case validate model of
                Ok draft ->
                    ( { model | saving = True, problem = Nothing }, tagDialogOut (E.object [ ( "save", encodeDraft draft ) ]) )

                Err problem ->
                    ( { model | problem = Just problem }, Cmd.none )

        CheckIn ->
            ( { model | saving = True, problem = Nothing }
            , tagDialogOut
                (E.object
                    [ ( "save"
                      , encodeDraft
                            { id = Nothing
                            , tagType = model.checkInTag
                            , day = model.day
                            , span = { start = Nothing, end = Nothing }
                            , note = ""
                            }
                      )
                    ]
                )
            )

        Clear ->
            ( reset model, focusType )

        Edit tag ->
            ( startEditing tag model
            , if tag.day == model.day then
                focusType

              else
                Cmd.batch [ focusType, askForCues tag.day ]
            )

        -- Fills the form rather than saving: the usual time may not be this day's.
        Use suggestion ->
            ( { model | tagType = suggestion.tagType, time = Tags.spanInput suggestion.span, problem = Nothing }
            , Task.attempt (\_ -> NoOp) (Dom.focus "atlas-tag-time")
            )

        Delete tagId ->
            ( if model.editing == Just tagId then
                reset model

              else
                model
            , tagDialogOut (E.object [ ( "remove", E.string tagId ) ])
            )

        FromHost value ->
            case D.decodeValue hostDecoder value of
                Ok (TagsChanged tags) ->
                    ( suggestAgain { model | tags = tags }, Cmd.none )

                Ok (CuesRead cues) ->
                    ( suggestAgain { model | cues = cues }, Cmd.none )

                Ok Saved ->
                    ( reset { model | saving = False }, focusType )

                Ok (Failed problem) ->
                    ( { model | saving = False, problem = Just problem }, Cmd.none )

                Err _ ->
                    ( model, Cmd.none )

        NoOp ->
            ( model, Cmd.none )


type FromHost
    = TagsChanged (List Tag)
    | CuesRead (Dict Int (List Cue))
    | Saved
    | Failed String


hostDecoder : D.Decoder FromHost
hostDecoder =
    D.oneOf
        [ D.field "tags" (D.list Tags.decoder) |> D.map TagsChanged
        , D.field "cues" TagCues.decoder |> D.map CuesRead
        , D.field "saved" D.bool |> D.map (always Saved)
        , D.field "error" D.string |> D.map Failed
        ]


validate : Model -> Result String Tags.Draft
validate model =
    let
        tagType =
            Tags.normalizeType model.tagType
    in
    if tagType == "" then
        Err "Enter a tag."

    else
        Tags.parseSpan model.now model.time
            |> Result.map
                (\span ->
                    { id = model.editing
                    , tagType = tagType
                    , day = model.day
                    , span = span
                    , note = String.trim model.note
                    }
                )


startEditing : Tag -> Model -> Model
startEditing tag model =
    suggestAgain
        { model
            | editing = Just tag.id
            , tagType = tag.tagType
            , day = tag.day
            , time = Tags.spanInput tag.span
            , note = tag.note
            , problem = Nothing
        }


reset : Model -> Model
reset model =
    { model | editing = Nothing, tagType = "", note = "", problem = Nothing }


suggestAgain : Model -> Model
suggestAgain model =
    { model
        | suggested =
            TagSuggestions.suggest { checkInTag = model.checkInTag, day = model.day, tags = model.tags, cues = model.cues }
    }


{-| The host reads the calendar, workouts and check-ins up to that day and sends the cues.
-}
askForCues : Day -> Cmd Msg
askForCues day =
    tagDialogOut (E.object [ ( "cues", Day.encode day ) ])


focusType : Cmd Msg
focusType =
    Task.attempt (\_ -> NoOp) (Dom.focus "atlas-tag-type")


encodeDraft : Tags.Draft -> E.Value
encodeDraft draft =
    E.object
        [ ( "id", Maybe.map E.string draft.id |> Maybe.withDefault E.null )
        , ( "type", E.string draft.tagType )
        , ( "day", Day.encode draft.day )
        , ( "start", Maybe.map (Tags.clockToString >> E.string) draft.span.start |> Maybe.withDefault E.null )
        , ( "end", Maybe.map (Tags.clockToString >> E.string) draft.span.end |> Maybe.withDefault E.null )
        , ( "note", E.string draft.note )
        ]



-- VIEW


view : Model -> Html Msg
view model =
    div [ class "atlas-tag-dialog" ]
        [ form [ onSubmit Submit ]
            [ field "Tag"
                model.problem
                [ input
                    [ id "atlas-tag-type"
                    , type_ "text"
                    , list "atlas-tag-types"
                    , placeholder "alcohol, late meal, caffeine…"
                    , value model.tagType
                    , onInput SetType
                    ]
                    []
                , datalist [ id "atlas-tag-types" ] (List.map (\t -> option [ value t ] []) (Tags.types model.tags))
                ]
            , suggestions model
            , field "Day" Nothing [ input [ type_ "date", value (Day.toString model.day), onInput SetDay ] [] ]
            , field "Time"
                (Just (timeHint model))
                [ input [ id "atlas-tag-time", type_ "text", placeholder "now, 19:00, 19-22, empty = all day", value model.time, onInput SetTime ] [] ]
            , field "Note" Nothing [ input [ type_ "text", placeholder "optional", value model.note, onInput SetNote ] [] ]
            , div [ class "atlas-modal-actions" ]
                [ if List.any (\t -> t.tagType == model.checkInTag) (Tags.onDay model.day model.tags) then
                    text ""

                  else
                    button [ type_ "button", onClick CheckIn ]
                        [ text (capitalize model.checkInTag)
                        , Ui.srOnly (", mark " ++ Kit.Date.display (Day.toString model.day) ++ " as reviewed")
                        ]
                , button [ type_ "button", onClick Clear ] [ text "Clear" ]
                , button [ type_ "submit", class "mod-cta", Html.Attributes.disabled model.saving ]
                    [ text
                        (if model.editing == Nothing then
                            "Add tag"

                         else
                            "Save tag"
                        )
                    ]
                ]
            ]
        , Html.h6 [] [ text "Tags on this day" ]
        , dayTags model
        ]


field : String -> Maybe String -> List (Html Msg) -> Html Msg
field name description control =
    div [ class "setting-item" ]
        [ div [ class "setting-item-info" ]
            [ div [ class "setting-item-name" ] [ text name ]
            , case description of
                Just d ->
                    div [ class "setting-item-description" ] [ text d ]

                Nothing ->
                    text ""
            ]
        , div [ class "setting-item-control" ] control
        ]


{-| Tags this day probably had, from its own data and earlier tags; a tap fills tag and time.
Hidden while a tag is being edited.
-}
suggestions : Model -> Html Msg
suggestions model =
    case ( model.editing, model.suggested ) of
        ( Nothing, (_ :: _) as suggested ) ->
            div [ class "atlas-tag-suggestions" ]
                (Html.span [ class "setting-item-description" ] [ text "Maybe:" ]
                    :: List.map
                        (\s ->
                            button [ type_ "button", class "atlas-tag-suggestion", onClick (Use s) ]
                                [ Html.span [ class ("atlas-tag-swatch atlas-tag-color-" ++ String.fromInt (Tags.colorSlot s.tagType)) ] []
                                , text s.tagType
                                , Html.span [ class "atlas-tag-suggestion-why" ] [ text (Tags.formatSpan s.span ++ " · " ++ s.reason) ]
                                ]
                        )
                        suggested
                )

        _ ->
            text ""


timeHint : Model -> String
timeHint model =
    case Tags.parseSpan model.now model.time of
        Ok span ->
            Tags.formatSpan span

        Err problem ->
            problem


dayTags : Model -> Html Msg
dayTags model =
    case Tags.onDay model.day model.tags of
        [] ->
            div [ class "setting-item-description" ] [ text "None yet." ]

        tags ->
            div [ class "atlas-tag-list" ] (List.map (tagRow model) tags)


tagRow : Model -> Tag -> Html Msg
tagRow model tag =
    div [ class "setting-item", classList [ ( "atlas-tag-editing", model.editing == Just tag.id ) ] ]
        [ div [ class "setting-item-info" ]
            [ div [ class "setting-item-name" ]
                [ Html.span [ class ("atlas-tag-swatch atlas-tag-color-" ++ String.fromInt (Tags.colorSlot tag.tagType)) ] []
                , text tag.tagType
                ]
            , div [ class "setting-item-description" ]
                [ text
                    (if tag.note == "" then
                        Tags.formatSpan tag.span

                     else
                        Tags.formatSpan tag.span ++ " · " ++ tag.note
                    )
                ]
            ]
        , div [ class "setting-item-control" ]
            [ button [ type_ "button", onClick (Edit tag) ] [ text "Edit", Ui.srOnly (" " ++ tag.tagType) ]
            , button [ type_ "button", class "atlas-quiet-danger", onClick (Delete tag.id) ] [ text "Delete", Ui.srOnly (" " ++ tag.tagType) ]
            ]
        ]


capitalize : String -> String
capitalize s =
    String.toUpper (String.left 1 s) ++ String.dropLeft 1 s
