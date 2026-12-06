import { createFormHook } from '@tanstack/react-form'

import { ConfirmPasswordField } from './confirm-password-field'
import { fieldContext, formContext } from './context'
import {
  CheckboxField,
  DateField,
  PasswordField,
  SelectField,
  TextareaField,
  TextField,
} from './fields'
import { SubmitButton } from './submit-button'

export const {
  useAppForm,
  withForm,
  withFieldGroup,
  useTypedAppFormContext,
  extendForm,
} = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: {
    TextField,
    PasswordField,
    ConfirmPasswordField,
    TextareaField,
    CheckboxField,
    SelectField,
    DateField,
  },
  formComponents: {
    SubmitButton,
  },
})
